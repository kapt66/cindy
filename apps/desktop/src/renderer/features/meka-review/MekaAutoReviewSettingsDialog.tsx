import * as Dialog from '@radix-ui/react-dialog';
import { Settings2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { MekaAutoReviewSettingsForm } from '@/components/settings/MekaAutoReviewSettingsSection';
import { Button } from '@/components/ui/button';

import type { MekaAutoReviewSettingsDialogFocus } from '../../../shared/meka-automation-readiness';
import { PICKER_FOOTER, PICKER_TITLE } from './types';

export function MekaAutoReviewSettingsDialog({
  focus,
  onClose,
}: {
  focus?: MekaAutoReviewSettingsDialogFocus;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);

  useEffect(() => {
    const onNavigate = () => onClose();
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, [onClose]);

  const keepOpenForPopper = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('[data-radix-popper-content-wrapper]')) {
      event.preventDefault();
    }
  };

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          className="modal-panel fixed inset-0 z-modal-nested m-auto flex h-fit max-h-[calc(100vh-32px)] w-[calc(100vw-32px)] max-w-lg flex-col overflow-hidden focus:outline-none"
          style={WINDOW_NO_DRAG_STYLE}
          onCloseAutoFocus={event => {
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onPointerDownOutside={event => event.preventDefault()}
          onInteractOutside={keepOpenForPopper}
          onFocusOutside={keepOpenForPopper}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border-default)] px-5 py-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--surface-chip)] text-[var(--text-primary)]">
              <Settings2 size={18} aria-hidden />
            </span>
            <div className="min-w-0">
              <Dialog.Title className={PICKER_TITLE}>{t('mekaAutoReview.settingsDialogTitle')}</Dialog.Title>
              <Dialog.Description className="text-12 text-[var(--text-secondary)]">
                {t('mekaAutoReview.settingsDialogDescription')}
              </Dialog.Description>
            </div>
          </header>
          <div className="min-h-0 overflow-y-auto px-5 py-4">
            <MekaAutoReviewSettingsForm variant="dialog" focus={focus} />
          </div>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaAutoReview.settingsDialogClose')}</Button>
            </Dialog.Close>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
