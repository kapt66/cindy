import * as Dialog from '@radix-ui/react-dialog';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { UnderlineTabs } from '@/components/ui/underline-tabs';
import { cn } from '@/lib/utils';
import type { MekaExecutionTaskReport, MekaExecutionTaskResult } from '../operations/useMekaExecutionTask';
import { useMekaWorkspaceServerLogs } from './useMekaWorkspaceServerLogs';

const MEKA_START_TAB = '';
const MEKA_EMPTY_LOG_LINES: readonly string[] = [];

export interface MekaWorkspaceServerStartProgress {
  readonly message: string;
  readonly lines: readonly string[];
  readonly progress?: MekaExecutionTaskReport['progress'];
  readonly outcome?: MekaExecutionTaskResult['outcome'];
}

export interface MekaWorkspaceServerLogsDialogProps {
  readonly workspaceId: string;
  readonly mekaOccupancyRevision: number;
  readonly mekaLegacyProcessNames: readonly string[];
  readonly operation?: MekaWorkspaceServerStartProgress;
  readonly onClose: () => void;
  readonly restoreFocusTarget: () => HTMLElement | null;
}

export function MekaWorkspaceServerLogsDialog({
  workspaceId,
  mekaOccupancyRevision,
  mekaLegacyProcessNames,
  operation,
  onClose,
  restoreFocusTarget,
}: MekaWorkspaceServerLogsDialogProps) {
  const { t } = useTranslation();
  const id = useId();
  const [selectedName, setSelectedName] = useState(MEKA_START_TAB);
  const { catalogue, detail, mekaSelectServiceManually } = useMekaWorkspaceServerLogs(
    workspaceId, selectedName, mekaOccupancyRevision, setSelectedName,
  );
  const processNames = catalogue?.kind === 'ready' ? catalogue.services
    : catalogue?.kind === 'unsupported' ? mekaLegacyProcessNames : MEKA_EMPTY_LOG_LINES;
  const active = processNames.includes(selectedName) ? selectedName : MEKA_START_TAB;
  const showingStart = active === MEKA_START_TAB;
  const lines = (showingStart ? operation?.lines : detail?.snapshot?.lines) ?? MEKA_EMPTY_LOG_LINES;
  const terminal = showingStart ? operation?.outcome : undefined;
  const progress = showingStart && !terminal ? operation?.progress : undefined;
  const failed = terminal === 'failed' || terminal === 'unknown';
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const closeButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    following.current = true;
  }, [active]);

  useLayoutEffect(() => {
    const element = scroll.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [active, lines, terminal]);

  const title = t('remoteWorkspace.server.mekaLogs.title');
  const tabs = [MEKA_START_TAB, ...new Set(processNames)];
  const tabItems = tabs.map((name, index) => ({
    value: name,
    label: name || t('remoteWorkspace.server.mekaLogs.startProgress'),
    id: `${id}-tab-${index}`,
    'aria-controls': name === active ? `${id}-panel-${index}` : undefined,
  }));
  const selectedTab = tabItems.find(({ value }) => value === active) ?? tabItems[0];
  const logsUnavailable = t('remoteWorkspace.server.mekaLogs.unavailable');
  const mekaFailureKey = (reason: string) => reason === 'auth' ? 'remoteWorkspace.error.auth'
    : reason === 'forbidden' ? 'remoteWorkspace.server.mekaLogs.denied'
    : reason === 'not-occupied' ? 'remoteWorkspace.error.occupyRequired'
    : reason === 'not-found' ? 'remoteWorkspace.admin.staleMissingTitle'
    : 'remoteWorkspace.server.mekaLogs.readFailed';
  const mekaCatalogueMessage = catalogue === undefined ? t('remoteWorkspace.server.mekaLogs.loading')
    : catalogue.kind === 'failed' ? t(mekaFailureKey(catalogue.reason))
    : processNames.length > 0 ? undefined
    : catalogue.kind === 'unsupported' ? logsUnavailable : t('remoteWorkspace.server.mekaLogs.noServices');
  const mekaReadFailure = detail?.failure ? t(mekaFailureKey(detail.failure)) : undefined;
  const mekaServiceMessage = catalogue?.kind === 'unsupported' ? logsUnavailable
    : mekaReadFailure ? undefined
    : !detail?.snapshot ? t('remoteWorkspace.server.mekaLogs.loading')
    : detail.snapshot.state === 'waiting' ? t('remoteWorkspace.server.mekaLogs.waiting')
    : lines.length === 0 ? t('remoteWorkspace.server.mekaLogs.empty') : undefined;

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          aria-describedby={undefined}
          className="modal-panel fixed inset-0 z-modal m-auto flex h-[min(560px,85dvh)] w-[calc(100%_-_2rem)] max-w-[920px] flex-col gap-3 p-4"
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            closeButton.current?.focus({ preventScroll: true });
            // Radix mounts the portal after the parent's first layout effect.
            if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocusTarget()?.focus({ preventScroll: true });
          }}
        >
          <Dialog.Title className="shrink-0 break-words text-16 font-medium text-[var(--confirm-title)]">
            {title}
          </Dialog.Title>
          <div className="min-w-0 shrink-0 overflow-x-auto overscroll-x-contain">
            <UnderlineTabs
              aria-label={title}
              className="w-max min-w-full flex-nowrap whitespace-nowrap"
              value={active}
              items={tabItems}
              onValueChange={mekaSelectServiceManually}
            />
          </div>
          {showingStart && operation && (!terminal || failed) ? (
            <div className="shrink-0 space-y-1">
              <p
                role="status"
                className={cn('line-clamp-2 break-words text-13', failed ? 'text-[var(--error-fg)]' : 'text-[var(--confirm-desc)]')}
                title={terminal ? undefined : operation.message}
              >
                {terminal === 'failed' ? t('remoteWorkspace.server.statusFailed')
                  : terminal === 'unknown' ? t('remoteWorkspace.server.operationUnknown') : operation.message}
              </p>
              {progress ? (
                <progress className="block w-full" aria-label={progress.label} value={progress.value} max={progress.total} />
              ) : null}
            </div>
          ) : null}
          {!showingStart && mekaReadFailure ? (
            <p role="status" className="shrink-0 text-13 text-[var(--error-fg)]">{mekaReadFailure}</p>
          ) : null}
          {!showingStart && detail?.snapshot?.truncated ? (
            <p className="shrink-0 text-12 text-[var(--text-secondary)]">{t('remoteWorkspace.server.mekaLogs.truncated')}</p>
          ) : null}
          <div
            ref={scroll}
            id={selectedTab['aria-controls']}
            role="tabpanel"
            aria-labelledby={selectedTab.id}
            tabIndex={0}
            onScroll={(event) => {
              const element = event.currentTarget;
              following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 16;
            }}
            className="min-h-0 flex-1 select-text overflow-y-auto overscroll-contain border-y border-[var(--border-default)] py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
          >
            {lines.length > 0 ? (
              <pre className="whitespace-pre-wrap break-all font-mono text-12 text-[var(--text-primary)]">
                {lines.join('\n')}
              </pre>
            ) : null}
            {!showingStart && mekaServiceMessage ? (
              <p className="text-13 text-[var(--confirm-desc)]">{mekaServiceMessage}</p>
            ) : null}
            {showingStart && !operation ? (
              <p className="text-13 text-[var(--confirm-desc)]">{t('remoteWorkspace.server.mekaLogs.noStart')}</p>
            ) : null}
            {terminal && operation ? (
              <p
                role={failed ? 'alert' : 'status'}
                className={cn('mt-2 whitespace-pre-wrap break-words text-13', failed ? 'text-[var(--error-fg)]' : 'text-[var(--confirm-desc)]')}
              >
                {operation.message}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {mekaCatalogueMessage ? (
              <p role="status" className="mr-auto text-12 text-[var(--confirm-desc)]">{mekaCatalogueMessage}</p>
            ) : null}
            <Dialog.Close asChild>
              <Button ref={closeButton} type="button">{t('mekaWorkspaceExecution.close')}</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
