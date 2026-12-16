import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight, Clipboard, Download, MessageSquare, RotateCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { focusPluginUiDraftEditor } from '@/cindy-brain/pluginUiContext';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useStableCallback } from '@/hooks/useStableCallback';
import { appendTextToDraft } from '@/lib/composerDraftStore';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';

import { formatMekaReviewDiagnosticsForChat, renderMekaReviewDiagnosticsMarkdown,
  type MekaReviewDiagnosticsReport, type MekaReviewRecoveryKind } from '../../../shared/meka-review-diagnostics';
import { formatMekaReviewDetail, reviewApprovalErrorCode } from './errorFormatting';
import { PICKER_TITLE } from './types';

export interface MekaReviewDiagnosticsNavigation {
  subscribe(listener: () => void): () => void;
  getPage(): string | null;
  goTo(path: string, state?: { returnTo: string }): void;
}

const noNavigation = { subscribe: () => () => undefined, getPage: () => null, goTo: () => undefined };

export interface MekaReviewDiagnosticsRecoveryVisit {
  returnPage: string;
  destination: string;
}

interface MekaReviewDiagnosticsDialogProps {
  sessionId: string | null;
  deviceId?: string | null;
  nested: boolean;
  onClose: (reason?: 'draft' | 'navigate', recoveryVisit?: MekaReviewDiagnosticsRecoveryVisit) => void;
  returnFocus?: () => void;
  navigation?: MekaReviewDiagnosticsNavigation;
}

type CollectionRequest = { kind: 'diagnostics' }
  | { kind: 'share-logs'; report: MekaReviewDiagnosticsReport };
type Collection =
  | { status: 'loading'; previous?: MekaReviewDiagnosticsReport }
  | { status: 'cancelled' | 'timeout' | 'unavailable' }
  | { status: 'error'; cause: unknown }
  | { status: 'success'; report: MekaReviewDiagnosticsReport };
type ExportAction = 'summary' | 'json' | 'save';

const COLLECTION_TIMEOUT_MS = 18_000;
const LOG_APPROVAL_TIMEOUT_MS = 75_000;
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };
const DANGER = 'text-[var(--text-danger)]';
const WARNING = 'text-[var(--warning-fg)]';

export function MekaReviewDiagnosticsDialog({ sessionId, deviceId, nested, onClose, returnFocus, navigation = noNavigation }: MekaReviewDiagnosticsDialogProps) {
  const { t } = useTranslation();
  const bridge = window.electronAPI?.mekaReviewSubmit;
  const [collection, setCollection] = useState<Collection>({ status: 'loading' });
  const [request, setRequest] = useState<CollectionRequest>({ kind: 'diagnostics' });
  const [sharedHostLogs, setSharedHostLogs] = useState<MekaReviewDiagnosticsReport['sections']['hostLogs']>();
  const [exporting, setExporting] = useState(false);
  const abortCollection = useRef<() => void>(undefined);
  const opener = useRef<HTMLElement | null>(null);
  const focusDraft = useRef(false);
  const navigating = useRef(false);
  const loading = collection.status === 'loading';
  const requestingLogs = loading && request.kind === 'share-logs';
  const report = collection.status === 'success' ? collection.report : collection.status === 'loading' ? collection.previous : undefined;
  const effectiveReport = useMemo(() => {
    if (!report || !sharedHostLogs) return report;
    const updated = { ...report, sections: { ...report.sections, hostLogs: sharedHostLogs } };
    return { ...updated, markdown: renderMekaReviewDiagnosticsMarkdown(updated) };
  }, [report, sharedHostLogs]);
  const acceptReport = useStableCallback((report: MekaReviewDiagnosticsReport) => setCollection({ status: 'success', report }));

  const notifyLogRequestError = useStableCallback((cause: unknown) => {
    const approvalCode = reviewApprovalErrorCode(cause);
    const ipcCode = extractIpcError(cause)?.code;
    if (approvalCode === 'MEKA_REVIEW_APPROVAL_DENIED' || approvalCode === 'MEKA_REVIEW_OWNER_DENIED') {
      toast.warning(t('mekaReviewSubmit.diagLogRequestDenied'));
    } else if (approvalCode === 'MEKA_REVIEW_APPROVAL_TIMEOUT' || approvalCode === 'MEKA_REVIEW_OWNER_TIMEOUT' ||
      ipcCode === 'MEKA_REVIEW_TIMEOUT' || ipcCode === 'DEVICE_LINK_TIMEOUT') {
      toast.warning(t('mekaReviewSubmit.diagLogRequestTimeout'));
    } else if (approvalCode === 'MEKA_REVIEW_APPROVAL_CANCELLED') {
      toast.warning(t('mekaReviewSubmit.diagLogRequestCancelled'));
    } else {
      toast.error(t('mekaReviewSubmit.diagLogRequestFailed'));
    }
  });

  useEffect(() => {
    const diagnose = bridge?.diagnose;
    if (!bridge || !diagnose) {
      setCollection({ status: 'unavailable' });
      return;
    }
    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    const shareLogs = request.kind === 'share-logs';
    let pending = true;
    let dispatched = false;
    const stop = () => {
      if (!pending) return;
      pending = false;
      clearTimeout(timer);
      controller.abort();
      if (dispatched) {
        void Promise.resolve().then(() => bridge.cancel({ requestId, ...(deviceId && { deviceId }) })).catch(() => undefined);
      }
    };
    const timer = setTimeout(() => {
      stop();
      if (shareLogs) {
        setCollection({ status: 'success', report: request.report });
        notifyLogRequestError('MEKA_REVIEW_APPROVAL_TIMEOUT');
      } else setCollection({ status: 'timeout' });
    }, shareLogs ? LOG_APPROVAL_TIMEOUT_MS : COLLECTION_TIMEOUT_MS);
    abortCollection.current = () => {
      stop();
      if (shareLogs) {
        setCollection({ status: 'success', report: request.report });
        notifyLogRequestError('MEKA_REVIEW_APPROVAL_CANCELLED');
      } else setCollection({ status: 'cancelled' });
    };
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      dispatched = true;
      return diagnose({ sessionId, deviceId, requestId, includeLogs: shareLogs || !deviceId,
        ...(shareLogs && { ownerApprovalRequested: true }) });
    }).then(report => {
      if (!pending) return;
      if (shareLogs) {
        const hostLogs = report.sections.hostLogs;
        setCollection({ status: 'success', report: request.report });
        if (report.scope === 'shared_guest' && hostLogs.status !== 'skipped') setSharedHostLogs(hostLogs);
        else notifyLogRequestError(report.timedOut ? 'MEKA_REVIEW_APPROVAL_TIMEOUT' : undefined);
      } else acceptReport(report);
    }, (cause: unknown) => {
      if (!pending) return;
      if (shareLogs) {
        setCollection({ status: 'success', report: request.report });
        notifyLogRequestError(cause);
      } else setCollection({ status: 'error', cause });
    }).finally(() => {
      pending = false;
      clearTimeout(timer);
    });
    return () => {
      abortCollection.current = undefined;
      stop();
    };
  }, [acceptReport, bridge, deviceId, notifyLogRequestError, request, sessionId]);

  const rerun = () => {
    if (loading) return;
    setSharedHostLogs(undefined);
    setCollection({ status: 'loading', previous: report });
    setRequest({ kind: 'diagnostics' });
  };

  const requestHostLogs = () => {
    if (!report || loading || !sessionId || !deviceId) return;
    setCollection({ status: 'loading', previous: report });
    setRequest({ kind: 'share-logs', report });
  };

  const appendReportToDraft = () => {
    if (!sessionId || !effectiveReport || loading) return;
    appendTextToDraft(sessionId, formatMekaReviewDiagnosticsForChat(effectiveReport));
    focusDraft.current = true;
    onClose('draft');
    toast.success(t('mekaReviewSubmit.diagDraftFilled'));
  };

  const exportReport = async (action: ExportAction) => {
    if (!effectiveReport || loading || exporting) return;
    const failureMessage = action === 'save'
      ? t('mekaReviewSubmit.diagSaveFailed', '无法保存诊断文件')
      : t('mekaReviewSubmit.diagCopyFailed', '无法写入剪贴板');
    setExporting(true);
    try {
      if (action === 'save') {
        const receipt = await bridge?.saveDiagnostics?.({ format: 'markdown', content: effectiveReport.markdown });
        if (receipt?.cancelled) return;
        if (receipt?.saved) {
          toast.success(t('mekaReviewSubmit.diagSaved', '已保存诊断文件'));
        } else {
          toast.error(failureMessage);
        }
      } else {
        const summary = [t('mekaReviewSubmit.diagTitle', '提审诊断'),
          ...(effectiveReport.bottlenecks.length
            ? effectiveReport.bottlenecks.map(({ title, evidence, suggestion }) => [title, evidence, suggestion].join('\n'))
            : [t('mekaReviewSubmit.diagNoBottlenecks', '未发现明显问题')]),
        ].join('\n\n');
        await window.navigator.clipboard.writeText(action === 'summary' ? summary : JSON.stringify(effectiveReport, null, 2));
        toast.success(action === 'summary'
          ? t('mekaReviewSubmit.diagCopiedMarkdown', '已复制诊断摘要')
          : t('mekaReviewSubmit.diagCopiedJson', '已复制完整诊断数据'));
      }
    } catch {
      toast.error(failureMessage);
    } finally {
      setExporting(false);
    }
  };

  const severityLabels = {
    critical: t('mekaReviewSubmit.diagCritical', '严重'),
    warning: t('mekaReviewSubmit.diagWarning', '警告'),
    info: t('mekaReviewSubmit.diagInfo', '提示'),
  };
  const statusLabels = {
    ok: t('mekaReviewSubmit.diagStatusOk', '正常'),
    partial: t('mekaReviewSubmit.diagStatusPartial', '部分完成'),
    error: t('mekaReviewSubmit.diagStatusError', '异常'),
    timeout: t('mekaReviewSubmit.diagStatusTimeout', '超时'),
    skipped: t('mekaReviewSubmit.diagStatusSkipped', '已跳过'),
    unavailable: t('mekaReviewSubmit.diagStatusUnavailable', '不可用'),
  };
  const sectionLabels = {
    environment: t('mekaReviewSubmit.diagEnvironment', '环境与 PSB'),
    sessionAndRepos: t('mekaReviewSubmit.diagSessionRepos', '任务与仓库'),
    p4Cli: t('mekaReviewSubmit.diagP4', 'P4 命令行工具'),
    recentEvents: t('mekaReviewSubmit.diagEvents', '近期事件'),
    aiScopeAnalysis: t('mekaReviewSubmit.diagAiScopeAnalysis', 'AI 分析详情'),
    hostLogs: t('mekaReviewSubmit.diagHostLogs', 'Cindy 运行日志'),
    pluginRuntime: t('mekaReviewSubmit.diagPlugin', '插件运行状态'),
    psbRuns: t('mekaReviewSubmit.diagPsbRuns', 'PSB 提审单'),
    guestLocal: t('mekaReviewSubmit.diagGuestLocal', '共享访客本地状态'),
    autoReviewAutomation: t('mekaReviewSubmit.diagAutoReviewTitle'),
    mcprAndGit: t('mekaReviewSubmit.diagConnectivity'),
  } satisfies Record<keyof MekaReviewDiagnosticsReport['sections'], string>;
  const automation = report?.sections.autoReviewAutomation?.data;
  const engineLabels = { 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi', acp: 'ACP' } as const;
  const readyLabels = {
    disabled: t('mekaAutoReview.off'),
    account_unavailable: t('mekaReviewSubmit.diagAutoReviewAccountUnavailable'),
    route_checking: t('mekaAutoReview.waiting'),
    route_unavailable: t('mekaAutoReview.modelUnavailable'),
    stopped: t('mekaReviewSubmit.diagAutoReviewStopped'),
  };
  const recoveryLabels: Record<MekaReviewRecoveryKind, string> = {
    open_auto_review_settings: t('mekaReviewSubmit.diagAutoReviewSettings'),
    open_plugin_settings: t('mekaReviewSubmit.diagPluginSettings'),
    relogin: t('mekaReviewSubmit.diagRelogin'),
    retry_diagnostics: t('mekaReviewSubmit.diagRerun', '重新诊断'),
  };
  const navigateForRecovery = (destination: '/add-account' | '/plugins' | '/settings?tab=meka-assistant') => {
    const currentPage = navigation.getPage();
    if (destination === currentPage) return rerun();
    navigating.current = true;
    onClose('navigate', currentPage ? { returnPage: currentPage, destination } : undefined);
    navigation.goTo(destination, destination === '/add-account' && currentPage ? { returnTo: currentPage } : undefined);
  };
  const runRecoveryAction = (kind: MekaReviewRecoveryKind) => {
    switch (kind) {
      case 'retry_diagnostics': return rerun();
      case 'relogin': return navigateForRecovery('/add-account');
      case 'open_plugin_settings': return navigateForRecovery('/plugins');
      case 'open_auto_review_settings': return navigateForRecovery('/settings?tab=meka-assistant');
    }
  };
  const ipcError = collection.status === 'error' ? extractIpcError(collection.cause) : null;
  const timedOut = collection.status === 'timeout' || ipcError?.code === 'MEKA_REVIEW_TIMEOUT' || ipcError?.code === 'DEVICE_LINK_TIMEOUT';
  const failure = timedOut ? t('mekaReviewSubmit.diagTimeout', '诊断超时，可重新诊断')
    : collection.status === 'unavailable' ? t('mekaReviewSubmit.diagUnavailable', '当前无法启动诊断')
    : collection.status === 'error' ? (
      ipcError && ipcError.code !== 'INTERNAL'
        ? formatMekaReviewDetail(ipcError.message.replace(/^\[[A-Z_0-9]+\]\s*/, '')) : ''
    ) || t('mekaReviewSubmit.diagFailed', '无法收集诊断报告') : undefined;
  const layer = nested ? 'z-modal-nested' : 'z-modal';

  return (
    <Dialog.Root open onOpenChange={(open) => {
      if (open) return;
      if (requestingLogs) abortCollection.current?.();
      onClose();
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className={cn('modal-scrim fixed inset-0', layer)} />
        <Dialog.Content
          className={cn('modal-panel fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(720px,calc(100vw-32px))] flex-col overflow-hidden focus:outline-none', layer)}
          style={WINDOW_NO_DRAG_STYLE}
          onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (navigating.current) return;
            const restoreFocus = returnFocus ?? (() => opener.current?.focus());
            if (focusDraft.current && sessionId) {
              requestAnimationFrame(() => { if (!focusPluginUiDraftEditor(sessionId)) restoreFocus(); });
            } else restoreFocus();
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <header className="shrink-0 border-b border-[var(--border-default)] px-5 py-4">
            <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.diagTitle', '提审诊断')}</Dialog.Title>
            <Dialog.Description className="mt-1 text-12 text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.diagDescription', '检查提审流程，找出可能受阻的原因。')}
            </Dialog.Description>
          </header>
          <div className="min-h-24 space-y-3 overflow-y-auto px-5 py-4">
            {loading && !requestingLogs && !report && <p role="status" className="flex items-center gap-2 text-13 text-[var(--text-primary)]">
              <Spinner size={14} />{t('mekaReviewSubmit.diagCollecting', '正在收集诊断信息…')}
            </p>}
            {collection.status === 'cancelled' && <p role="status" className="text-13 text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.diagCancelled', '诊断已取消')}
            </p>}
            {failure && <p role="alert" className={cn('break-words text-13', DANGER)}>{failure}</p>}
            {report && <>
              <section className="rounded-lg border border-[var(--border-default)] bg-[var(--surface)] p-3">
                <h3 className="text-14 font-medium text-[var(--text-primary)]">{t('mekaReviewSubmit.diagSummary', '可能受阻的原因')}</h3>
                {report.timedOut && <p className={cn('mt-1 text-12', WARNING)}>{t('mekaReviewSubmit.diagPartialReport', '部分检查超时，已保留收集到的信息。')}</p>}
                {report.bottlenecks.length ? (
                  <ul className="mt-2 divide-y divide-[var(--border-default)]">
                    {report.bottlenecks.toSorted((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]).map((item) => {
                      const kind = item.recoveryAction?.kind;
                      const canRecover = kind && Object.hasOwn(recoveryLabels, kind) && !deviceId &&
                        !(automation && (kind === 'open_auto_review_settings' || kind === 'retry_diagnostics')) &&
                        (navigation !== noNavigation || kind === 'retry_diagnostics');
                      return (
                        <li key={item.code} className="space-y-1 break-words py-2 first:pt-0 last:pb-0">
                          <div className="flex flex-wrap items-center gap-2 text-13 font-medium text-[var(--text-primary)]">
                            <Badge tone="outline" className={item.severity === 'critical' ? DANGER : item.severity === 'warning' ? WARNING : undefined}>
                              {severityLabels[item.severity]}
                            </Badge>
                            {item.title}
                          </div>
                          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-12 text-[var(--text-secondary)]">
                            <dt>{t('mekaReviewSubmit.diagEvidence', '检查结果')}</dt><dd>{item.evidence}</dd>
                            <dt>{t('mekaReviewSubmit.diagSuggestion', '建议')}</dt><dd>{item.suggestion}</dd>
                          </dl>
                          {canRecover && <Button variant="secondary" size="sm" disabled={loading}
                            onClick={() => runRecoveryAction(kind)}>
                            {recoveryLabels[kind]}
                          </Button>}
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="mt-1 text-13 text-[var(--text-secondary)]">
                  {t('mekaReviewSubmit.diagNoBottlenecks', '未发现明显问题')}
                </p>}
              </section>
              {automation && !deviceId && <section className="space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-14 font-medium text-[var(--text-primary)]">{sectionLabels.autoReviewAutomation}</h3>
                  <Badge tone="outline">{automation.enabled ? t('mekaReviewSubmit.diagAutoReviewEnabled') : t('mekaAutoReview.off')}</Badge>
                  {automation.running && <Badge tone="outline">{t('scheduler.runs.status.running')}</Badge>}
                </div>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-12 text-[var(--text-secondary)]">
                  <dt>{t('mekaAutoReview.model')}</dt>
                  <dd className="break-words">{engineLabels[automation.preferredEngine]} · {automation.modelLabel || statusLabels.unavailable}</dd>
                  <dt>{t('mekaReviewSubmit.diagAutoReviewReadiness')}</dt>
                  <dd>{automation.ready ? t('mekaAutoReview.ready') :
                    automation.reason ? readyLabels[automation.reason] : statusLabels.unavailable}</dd>
                  <dt>{t('mekaReviewSubmit.diagAutoReviewActiveTasks')}</dt>
                  <dd>{automation.activeSlots} / {automation.maxConcurrency}</dd>
                  {automation.lastReportedAt !== null && <>
                    <dt>{t('mekaReviewSubmit.diagAutoReviewLastSync')}</dt>
                    <dd>{new Date(automation.lastReportedAt).toLocaleString()} · {automation.lastSyncOk ? statusLabels.ok : statusLabels.error}</dd>
                  </>}
                  {(automation.lastError || automation.lastErrorDetail) && <>
                    <dt>{t('mekaReviewSubmit.diagAutoReviewError')}</dt>
                    <dd className={cn('break-words', WARNING)}>{automation.lastErrorDetail ||
                      (automation.lastError && t(`mekaAutoReview.errors.${automation.lastError}`))}</dd>
                  </>}
                </dl>
                <div className="flex flex-wrap gap-2">
                  {navigation !== noNavigation && <Button variant="secondary" size="sm" disabled={loading}
                    onClick={() => runRecoveryAction('open_auto_review_settings')}>
                    {recoveryLabels.open_auto_review_settings}
                  </Button>}
                  <Button variant="secondary" size="sm" disabled={loading} loading={loading && !requestingLogs} onClick={rerun}>
                    {recoveryLabels.retry_diagnostics}
                  </Button>
                </div>
              </section>}
              <div className="divide-y divide-[var(--border-default)]">
                {(Object.keys(sectionLabels) as (keyof typeof sectionLabels)[]).map((key) => {
                  const section = key === 'hostLogs' ? sharedHostLogs ?? report.sections.hostLogs : report.sections[key];
                  if (!section || (key === 'autoReviewAutomation' && automation)) return null;
                  const { status, durationMs, error, data } = section;
                  const errorCopy = error ? formatMekaReviewDetail(error) : '';
                  const technicalError = error && error !== errorCopy ? error : null;
                  const canRequestLogs = key === 'hostLogs' && status === 'skipped' &&
                    report.scope === 'shared_guest' && sessionId && deviceId;
                  return <details key={key} className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-md py-2 text-13 text-[var(--text-primary)]">
                      <ChevronRight size={14} aria-hidden="true" className="shrink-0 group-open:rotate-90" />
                      <span className="min-w-0 flex-1 font-medium">{sectionLabels[key]}</span>
                      <Badge tone="outline" className={status === 'error' ? DANGER : status === 'timeout' || status === 'partial' ? WARNING : undefined}>
                        {statusLabels[status]}
                      </Badge>
                      <span className="shrink-0 text-12 tabular-nums text-[var(--text-secondary)]">
                        {t('mekaReviewSubmit.diagDuration', '{{duration}} 毫秒', { duration: durationMs })}
                      </span>
                    </summary>
                    {errorCopy && <p className="mb-2 break-words text-12 text-[var(--text-secondary)]">{errorCopy}</p>}
                    {canRequestLogs ? <div className="mb-2 space-y-2">
                      <p className="text-12 text-[var(--text-secondary)]">{t('mekaReviewSubmit.diagLogRequestDescription')}</p>
                      <Button variant="secondary" size="sm" disabled={loading} loading={requestingLogs} onClick={requestHostLogs}>
                        {requestingLogs ? t('mekaReviewSubmit.approvalWaiting') : t('mekaReviewSubmit.diagLogRequest')}
                      </Button>
                    </div> : data !== null || technicalError ? <details className="group/technical mb-2">
                      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-12 text-[var(--text-secondary)]">
                        <ChevronRight size={12} aria-hidden className="shrink-0 group-open/technical:rotate-90" />
                        {t('mekaReviewSubmit.diagTechnicalDetails', '查看技术详情')}
                      </summary>
                      <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--surface)] p-2 font-mono text-12 text-[var(--text-primary)]">
                        {[technicalError, data === null ? null : key === 'hostLogs'
                          ? (sharedHostLogs ?? report.sections.hostLogs).data?.lines.join('\n') : JSON.stringify(data, null, 2)]
                          .filter(Boolean).join('\n')}
                      </pre>
                    </details> : !error && <p className="mb-2 text-12 text-[var(--text-secondary)]">{t('mekaReviewSubmit.diagNoDetails', '暂无详情')}</p>}
                  </details>;
                })}
              </div>
            </>}
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-5 py-3">
            {report && <div className="flex flex-wrap gap-2">
              {sessionId && <Button variant="cta" size="sm" disabled={loading || exporting} onClick={appendReportToDraft}>
                <MessageSquare size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagSendToChat')}
              </Button>}
              <Button variant={sessionId ? 'secondary' : 'cta'} size="sm" disabled={loading || exporting} onClick={() => void exportReport('summary')}>
                <Clipboard size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagCopyMarkdown', '复制诊断摘要')}
              </Button>
              <Button variant="secondary" size="sm" disabled={loading || exporting} onClick={() => void exportReport('json')}>
                {t('mekaReviewSubmit.diagCopyJson', '复制完整数据')}
              </Button>
              <Button variant="secondary" size="sm" disabled={loading || exporting} onClick={() => void exportReport('save')}>
                <Download size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagSave', '保存文件')}
              </Button>
            </div>}
            <div className="ml-auto flex flex-wrap gap-2">
              {loading ? <Button variant="secondary" size="sm" onClick={() => abortCollection.current?.()}>
                {requestingLogs ? t('mekaReviewSubmit.approvalCancelRequest') : t('mekaReviewSubmit.diagCancel', '取消收集')}
              </Button> : <Button variant={collection.status === 'cancelled' ? 'cta' : 'secondary'} size="sm" disabled={exporting} onClick={() => rerun()}>
                <RotateCw size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagRerun', '重新诊断')}
              </Button>}
              <Dialog.Close asChild>
                <Button variant="secondary" size="sm">{t('mekaReviewSubmit.diagClose', '关闭')}</Button>
              </Dialog.Close>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
