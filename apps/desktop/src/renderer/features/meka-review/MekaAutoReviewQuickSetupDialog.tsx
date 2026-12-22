import * as Dialog from '@radix-ui/react-dialog';
import { Settings2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PluginTaskPrefs } from '@/cindy-brain/PluginTaskPrefs';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { isDataOwnerPushCurrent } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';

import { MEKA_AUTO_REVIEW_MODEL_PREFS_ID, type MekaAutoReviewEnableResult, type MekaAutoReviewQuickSetupRequest,
  type MekaAutoReviewQuickSetupResponse } from '../../../shared/meka-automation-readiness';
import type { MekaReviewDesktopSubmitBridge } from '../../../shared/meka-review-submit';
import { redactSubmitErrorText } from '../../../shared/meka-submit-error';
import { PICKER_FOOTER, PICKER_TITLE } from './types';

function hasSavedModel(): boolean {
  const prefs = window.electronAPI.ghosts.errandPrefsSync(MEKA_AUTO_REVIEW_MODEL_PREFS_ID);
  return prefs.ready !== false && Boolean(prefs.config?.model || prefs.config?.modelGroup || prefs.auxiliaryModelLabel);
}

function setupError(result: MekaAutoReviewEnableResult | undefined): string {
  if (!result || result.status === 'cancelled') return '';
  return redactSubmitErrorText([...new Set([result.reason || result.readiness.reason,
    result.lastErrorDetail || result.readiness.lastErrorDetail].filter(Boolean))].join(' · '));
}

export function MekaAutoReviewQuickSetupDialog({ request, respond, onClose }: {
  request: MekaAutoReviewQuickSetupRequest;
  respond: NonNullable<MekaReviewDesktopSubmitBridge['respondAutoReviewQuickSetup']>;
  onClose(requestId: string): void;
}) {
  const { t } = useTranslation();
  const { requestId, readiness } = request;
  const [modelSaved, setModelSaved] = useState(hasSavedModel);
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const cancelling = useRef(false);
  const active = useRef(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const details = redactSubmitErrorText([...new Set([readiness.reason, readiness.lastErrorDetail].filter(Boolean))].join(' · '));

  useEffect(() => {
    active.current = true;
    const off = window.electronAPI.ghosts.onErrandPrefsChanged?.((payload, ownerStamp) => {
      if (payload?.ghostId === MEKA_AUTO_REVIEW_MODEL_PREFS_ID && isDataOwnerPushCurrent(ownerStamp)) setModelSaved(hasSavedModel());
    });
    setModelSaved(hasSavedModel());
    return () => { active.current = false; off?.(); };
  }, []);

  const send = useCallback(async (action: MekaAutoReviewQuickSetupResponse['action'], navigating = false) => {
    if (cancelling.current || (pending.current && !navigating)) return;
    if (action === 'complete') {
      pending.current = true;
      setSubmitting(true);
    } else cancelling.current = true;
    try {
      const reply = await respond({ requestId, action });
      if (!active.current) return;
      if (reply.closed) onClose(requestId);
      else if (!cancelling.current || action === 'cancel') toast.error(setupError(reply.result) || t('mekaAutoReview.saveFailed'));
    } catch (error) {
      if (active.current && (!cancelling.current || action === 'cancel')) {
        const detail = redactSubmitErrorText(extractIpcError(error)?.message || (error instanceof Error ? error.message : ''));
        toast.error(detail || t('mekaAutoReview.saveFailed'));
      }
    } finally {
      if (action === 'cancel') cancelling.current = false;
      else {
        pending.current = false;
        if (active.current) setSubmitting(false);
      }
    }
  }, [onClose, requestId, respond, t]);

  useEffect(() => {
    const onNavigate = () => void send('cancel', true);
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, [send]);

  const keepOpen = (event: Event) => {
    if (pending.current || (event.target instanceof Element && event.target.closest('[data-radix-popper-content-wrapper]'))) event.preventDefault();
  };

  return <Dialog.Root open onOpenChange={open => { if (!open) void send('cancel'); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
      <Dialog.Content className="modal-panel fixed inset-0 z-modal-nested m-auto flex h-fit max-h-[calc(100vh-32px)] w-[calc(100vw-32px)] max-w-md flex-col overflow-hidden focus:outline-none"
        style={WINDOW_NO_DRAG_STYLE}
        onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus(); }}
        onCloseAutoFocus={event => { if (opener?.isConnected) { event.preventDefault(); opener.focus(); } }}
        onEscapeKeyDown={event => { if (pending.current) event.preventDefault(); }}
        onPointerDownOutside={event => event.preventDefault()} onInteractOutside={keepOpen} onFocusOutside={keepOpen}>
        <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border-default)] px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--surface-chip)] text-[var(--text-primary)]"><Settings2 size={18} aria-hidden /></span>
          <Dialog.Title className={PICKER_TITLE}>{t('mekaAutoReview.quickSetupTitle')}</Dialog.Title>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4" aria-busy={submitting}>
          <Dialog.Description className="whitespace-pre-wrap break-words text-13 text-[var(--text-secondary)]">
            {t('mekaAutoReview.quickSetupDescription')}{details && <span className="mt-1 block text-12">{details}</span>}
          </Dialog.Description>
          <PluginTaskPrefs ghostId={MEKA_AUTO_REVIEW_MODEL_PREFS_ID} showTaskRows={false} disabled={submitting}
            embeddedModel={{ title: t('mekaAutoReview.model'), settingId: 'mekaAutoReview.model', toastErrorsOnly: true }} />
        </div>
        <footer className={PICKER_FOOTER}>
          <Dialog.Close asChild>
            <Button variant="secondary" ref={cancelButton} disabled={submitting}>{t('mekaReviewSubmit.cancel')}</Button>
          </Dialog.Close>
          <Button variant="cta" className="h-auto min-h-8 min-w-0 whitespace-normal break-words" loading={submitting}
            disabled={!modelSaved && !readiness.routeReady} onClick={() => void send('complete')}>{t('mekaAutoReview.quickSetupSave')}</Button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
