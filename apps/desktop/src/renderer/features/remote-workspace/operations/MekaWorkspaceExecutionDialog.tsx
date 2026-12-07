import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { isMekaRemoteTaskActive, type MekaRemoteTaskRecord, type MekaWorkspaceTaskLogs } from '../../../../shared/meka-remote-tasks';

export interface MekaWorkspaceExecutionRow {
  readonly id: string;
  readonly stage: string;
  readonly status?: string;
  readonly message?: string;
}

interface MekaRemoteTaskExecutionDialogProps {
  readonly title: string;
  readonly description: string;
  readonly task?: MekaRemoteTaskRecord;
  readonly log?: MekaWorkspaceTaskLogs;
  readonly error?: string | null;
  readonly reconnecting: boolean;
  readonly cancelling: boolean;
  readonly onCancel?: () => void;
  readonly mekaObservationUnavailable?: boolean;
  readonly mekaRetry?: { label: string; run: () => void };
  readonly onClose: () => void;
  readonly onInteract: () => void;
}

const MEKA_TASK_LOG_COLORS = {
  system: 'text-[var(--text-secondary)]',
  stdout: 'text-[var(--text-primary)]',
  stderr: 'text-[var(--text-danger)]',
  result: 'font-medium text-[var(--text-primary)]',
} as const;

export function MekaRemoteTaskExecutionDialog({
  title, description, task, log, error, reconnecting, cancelling, onCancel, mekaRetry, mekaObservationUnavailable, onClose, onInteract,
}: MekaRemoteTaskExecutionDialogProps) {
  const { t, i18n } = useTranslation();
  const body = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const mekaRestoreFocus = useRef<HTMLElement | null>(null);
  const [following, setFollowing] = useState(true);
  const active = !mekaObservationUnavailable && (task ? isMekaRemoteTaskActive(task.state) : !error);
  const stopping = cancelling || task?.state === 'cancelling';
  const phase = mekaObservationUnavailable ? 'dispatchUnknown' : stopping ? 'cancelling' : task?.state ?? (error ? 'dispatchUnknown' : 'queued');
  const cancelDisabled = !task || !task.cancellable || !onCancel || stopping;
  const time = new Intl.DateTimeFormat(i18n.language || undefined, { timeStyle: 'medium' });
  useLayoutEffect(() => {
    if (following && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [following, log?.lastSeq, task?.state, task?.result, error]);
  let result = '';
  if (task && !active && task.result != null) {
    result = typeof task.result === 'string' ? task.result : JSON.stringify(task.result, null, 2);
  }
  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          className="modal-panel fixed inset-0 z-modal-raised m-auto flex h-[min(560px,85dvh)] w-[calc(100%_-_2rem)] max-w-[600px] flex-col gap-3 p-4"
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            mekaRestoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            close.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!mekaRestoreFocus.current?.isConnected) return;
            event.preventDefault();
            mekaRestoreFocus.current.focus({ preventScroll: true });
          }}
          onPointerDown={onInteract}
          onKeyDown={onInteract}
        >
          <header className="shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <Dialog.Title className="break-words text-16 font-medium text-[var(--confirm-title)]">{title}</Dialog.Title>
              <span role="status" className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-12 text-[var(--text-secondary)]">
                {t('mekaRemoteTask.state.' + phase)}
              </span>
            </div>
            <Dialog.Description className="mt-1 text-13 text-[var(--confirm-desc)]">{description}</Dialog.Description>
            {reconnecting ? <p role="status" className="mt-1 text-12 text-[var(--text-secondary)]">{t('mekaRemoteTask.reconnecting')}</p> : null}
          </header>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={body} tabIndex={0}
              aria-label={t('mekaWorkspaceExecution.logs')}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-y border-[var(--border-default)] py-2 text-12"
              onScroll={(event) => {
                const node = event.currentTarget;
                const atEnd = node.scrollHeight - node.clientHeight - node.scrollTop <= 8;
                if (!atEnd) onInteract();
                setFollowing(atEnd);
              }}>
              {log?.truncated || task?.logsTruncated ? <p>{t('mekaWorkspaceExecution.logsTruncated')}</p> : null}
              {log?.entries.length ? (
                <ol className="select-text whitespace-pre-wrap break-words font-mono">
                  {log.entries.map((entry) => (
                    <li key={entry.seq} className={MEKA_TASK_LOG_COLORS[entry.stream]}>
                      {entry.ts <= 8.64e15 ? <time className="mr-2 text-[var(--text-tertiary)]">{time.format(entry.ts)}</time> : null}
                      <span className="mr-2 text-[var(--text-secondary)]">{t('mekaRemoteTask.stream.' + entry.stream)}</span>
                      {entry.text}
                    </li>
                  ))}
                </ol>
              ) : <p>{t(active ? 'mekaWorkspaceExecution.logsWaiting' : 'mekaWorkspaceExecution.logsEmpty')}</p>}
              {task?.progress?.text && active ? <p className="mt-2">{task.progress.text}</p> : null}
              {result || task?.errorZh || error ? (
                <section className="mt-3 space-y-1 border-t border-[var(--border-default)] pt-2">
                  <h3 className="font-medium">{t('mekaRemoteTask.result')}</h3>
                  {task?.errorZh || error ? <p role="alert" className="text-[var(--text-danger)]">{error ?? task?.errorZh}</p> : null}
                  {result ? <pre className="whitespace-pre-wrap break-words font-mono">{result}</pre> : null}
                </section>
              ) : null}
            </div>
            {!following ? <Button type="button" className="absolute bottom-2 end-2" size="xs" variant="secondary"
              onClick={() => setFollowing(true)}>{t('mekaRemoteTask.scrollBottom')}</Button> : null}
          </div>
          <footer className="flex shrink-0 flex-wrap items-center gap-2">
            {active && cancelDisabled && !stopping && task ? (
              <span className="text-12 text-[var(--text-secondary)]">{task.cancelDisabledReasonZh ?? t('mekaWorkspaceExecution.cannotTerminate')}</span>
            ) : null}
            <div className="ml-auto flex flex-wrap justify-end gap-2">
              {!active && mekaRetry ? <Button variant="secondary" onClick={mekaRetry.run}>{mekaRetry.label}</Button> : null}
              <Button ref={close} variant={active ? 'secondary' : 'primary'} onClick={onClose}>
                {t(active ? 'mekaRemoteTask.closeBackground' : 'mekaWorkspaceExecution.close')}
              </Button>
              {active && task ? <Button variant="secondary" tone="danger" disabled={cancelDisabled} onClick={onCancel}>
                {t(stopping ? 'mekaWorkspaceExecution.terminating' : 'mekaRemoteTask.terminate')}
              </Button> : null}
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface MekaWorkspaceExecutionLogs {
  readonly lines: readonly {
    readonly sequence: number;
    readonly text: string;
    readonly timestamp?: string;
  }[];
  readonly truncated?: boolean;
}

export interface MekaWorkspaceExecutionDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly phase: 'running' | 'cancelling' | 'terminal';
  readonly rows: readonly MekaWorkspaceExecutionRow[];
  readonly description?: string;
  readonly message?: string;
  readonly details?: ReactNode;
  readonly logs?: MekaWorkspaceExecutionLogs;
  readonly progress?: { readonly value: number; readonly total: number; readonly label: string };
  readonly cancel?: { readonly request: () => void } | { readonly disabledReason: string };
  readonly onClose: () => void;
  readonly restoreFocusTarget?: () => HTMLElement | null;
  readonly shouldRestoreFocus?: () => boolean;
  readonly onOpenReady?: () => void;
}

export function MekaWorkspaceExecutionDialog({
  open, title, phase, rows, description, message, details, logs, progress, cancel, onClose,
  restoreFocusTarget, shouldRestoreFocus, onOpenReady,
}: MekaWorkspaceExecutionDialogProps) {
  const { t } = useTranslation();
  const closeButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const requested = useRef(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  useEffect(() => {
    if (phase !== 'terminal') return;
    requested.current = false;
    setCancelRequested(false);
  }, [phase]);
  const active = phase !== 'terminal';
  const request = cancel && 'request' in cancel ? cancel.request : undefined;
  const cancelling = phase === 'cancelling' || (request !== undefined && cancelRequested);
  const cancelReason = !request
    ? (cancel && 'disabledReason' in cancel ? cancel.disabledReason : t('mekaWorkspaceExecution.cannotTerminate'))
    : undefined;
  const visibleLines = logs?.lines.slice(-200) ?? [];
  const logsTruncated = logs && (logs.truncated || logs.lines.length > visibleLines.length ||
    visibleLines.some((line) => line.text.length > 2048));
  const displayProgress = progress && Number.isFinite(progress.value) &&
    Number.isFinite(progress.total) && progress.total > 0 && progress.value >= 0 && progress.value <= progress.total;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          className="modal-panel fixed inset-0 z-modal-raised m-auto flex h-fit max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-[460px] flex-col gap-3 p-4"
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            closeButton.current?.focus();
            onOpenReady?.();
          }}
          onCloseAutoFocus={(event) => {
            if (shouldRestoreFocus?.() === false) {
              event.preventDefault();
              return;
            }
            const target = restoreFocusTarget?.() ?? opener.current;
            if (!target?.isConnected) return;
            event.preventDefault();
            target.focus();
          }}
        >
          <div className="shrink-0">
            <Dialog.Title className="break-words text-16 font-medium text-[var(--confirm-title)]">{title}</Dialog.Title>
            <Dialog.Description className="mt-1 text-13 text-[var(--confirm-desc)]" hidden={!description && !active}>
              {description ?? (active ? t('mekaWorkspaceExecution.continues') : undefined)}
            </Dialog.Description>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain break-words text-13 text-[var(--confirm-desc)]">
            {message ? <p role="status" className="mb-2">{message}</p> : null}
            {displayProgress && progress ? (
              <progress className="mb-2 w-full" aria-label={progress.label} value={progress.value} max={progress.total} />
            ) : null}
            {rows.length > 0 ? (
              <ol className="space-y-2">
                {rows.map((row) => (
                  <li key={row.id} className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-[var(--text-primary)]">{row.stage}</span>
                      {row.status ? <span>{row.status}</span> : null}
                    </div>
                    {row.message ? <p className="whitespace-pre-wrap">{row.message}</p> : null}
                  </li>
                ))}
              </ol>
            ) : null}
            {logs ? (
              <section aria-label={t('mekaWorkspaceExecution.logs')} className="mt-3">
                <h3 className="mb-1 font-medium text-[var(--text-primary)]">{t('mekaWorkspaceExecution.logs')}</h3>
                {logsTruncated ? <p>{t('mekaWorkspaceExecution.logsTruncated')}</p> : null}
                {visibleLines.length ? (
                  <ol className="max-h-48 select-text overflow-auto whitespace-pre-wrap break-all font-mono text-12" tabIndex={0}
                    aria-label={t('mekaWorkspaceExecution.logs')}>
                    {visibleLines.map((line) => (
                      <li key={line.sequence}>
                        {line.timestamp ? <span className="mr-2 text-[var(--text-tertiary)]">{line.timestamp.slice(0, 48)}</span> : null}
                        {line.text.slice(0, 2048)}
                      </li>
                    ))}
                  </ol>
                ) : <p>{t(active ? 'mekaWorkspaceExecution.logsWaiting' : 'mekaWorkspaceExecution.logsEmpty')}</p>}
              </section>
            ) : null}
            {details}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {active && cancelReason && !cancelling ? <p className="mr-auto text-12 text-[var(--confirm-desc)]">{cancelReason}</p> : null}
            {active ? (
              <Button type="button" variant="secondary" tone="danger" disabled={!request || cancelling} onClick={() => {
                if (!request || requested.current || cancelling) return;
                requested.current = true;
                setCancelRequested(true);
                request();
              }}>
                {t(cancelling ? 'mekaWorkspaceExecution.terminating' : 'mekaWorkspaceExecution.terminate')}
              </Button>
            ) : null}
            <Button ref={closeButton} type="button" onClick={onClose}>{t('mekaWorkspaceExecution.close')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
