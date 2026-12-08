import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { SettingsDrawerScope, SettingsNotice } from '@/components/ui/settings-rows';
import { Tip } from '@/components/ui/tooltip';
import { SessionCollabSettingsMenu } from './SessionCollabSettingsMenu';
import type { SessionCollabClient } from './sessionCollab';
import { useCollabText } from './useCollabText';

export interface SessionCollabSettingsDrawerProps {
  open: boolean;
  sessionId: string;
  client: SessionCollabClient | null;
  readOnly?: boolean;
  onClose: () => void;
  onOpenInvite?: () => void;
}

/**
 * Right-anchored session settings drawer matching Cindy's native drawer shell
 * (without the companion avatar hero); renders only on-demand session controls.
 */
export function SessionCollabSettingsDrawer({
  open,
  sessionId,
  client,
  readOnly = false,
  onClose,
  onOpenInvite,
}: SessionCollabSettingsDrawerProps) {
  const text = useCollabText();
  function closeOnEscape(event: KeyboardEvent) {
    event.preventDefault();
    if (!event.isComposing && event.keyCode !== 229) onClose();
  }
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal">
          <Dialog.Content
            aria-describedby={undefined}
            data-testid="session-collab-settings-drawer"
            onEscapeKeyDown={closeOnEscape}
            className="fixed inset-y-0 right-0 z-float flex w-full max-w-md flex-col border-l border-[var(--border-default)] bg-[var(--surface)] outline-none"
            style={WINDOW_NO_DRAG_STYLE}
          >
            <header className="flex h-14 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-default)] pl-5 pr-3">
              <Dialog.Title className="min-w-0 flex-1 truncate text-15 font-medium text-[var(--text-primary)]">
                {text('settingsDrawerTitle')}
              </Dialog.Title>
              <Tip text={text('close')} side="bottom" onEscapeKeyDown={closeOnEscape}>
                <Dialog.Close
                  type="button"
                  aria-label={text('close')}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <X size={17} aria-hidden />
                </Dialog.Close>
              </Tip>
            </header>
            <SettingsDrawerScope>
              <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5">
                {client ? (
                  <SessionCollabSettingsMenu
                    key={sessionId}
                    sessionId={sessionId}
                    client={client}
                    readOnly={readOnly}
                    onOpenInvite={onOpenInvite}
                  />
                ) : (
                  <SettingsNotice>
                    <p role="status">{text('unavailable')}</p>
                  </SettingsNotice>
                )}
              </div>
            </SettingsDrawerScope>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
