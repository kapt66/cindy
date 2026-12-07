import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type {
  MekaWorkspaceReviewIssue,
  MekaWorkspaceReviewReadBridge,
  MekaWorkspaceReviewReadResult,
} from '../../../../shared/meka-workspace-review';

export function MekaWorkspaceReviewJiraDialog({
  bridge, sessionId, onChoose,
}: {
  readonly bridge: MekaWorkspaceReviewReadBridge;
  readonly sessionId: string;
  readonly onChoose: (issue: MekaWorkspaceReviewIssue) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [response, setResponse] = useState<MekaWorkspaceReviewReadResult | null>(null);
  const listId = useId();
  const term = query.trim();
  const issues = response?.kind === 'jira' ? response.issues : [];
  const select = (issue: MekaWorkspaceReviewIssue) => {
    setOpen(false);
    onChoose(issue);
  };

  useEffect(() => {
    if (!open || term.length < 2) return;
    let current = true;
    let requestId: string | undefined;
    const timer = window.setTimeout(() => {
      const id = crypto.randomUUID();
      requestId = id;
      void bridge.read({ requestId: id, sessionId, kind: 'jira', query: term }).then(
        (result) => { if (current) setResponse(result); },
        () => { if (current) setResponse({ kind: 'failure', reason: 'unavailable' }); },
      );
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
      if (requestId) void bridge.cancel(requestId).catch(() => undefined);
    };
  }, [bridge, sessionId, term, open]);

  const status = term.length < 2 ? 'hint'
    : response === null ? 'loading'
    : response.kind === 'failure' ? response.reason
    : issues.length === 0 ? 'emptyIssues' : null;

  return (
    <Dialog.Root open={open} onOpenChange={(value) => {
      setOpen(value);
      if (value) {
        setQuery('');
        setActive(-1);
        setResponse(null);
      }
    }}>
      <Dialog.Trigger asChild>
        <Button size="sm" variant="secondary">{t('mekaWorkspaceReview.findJira')}</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" />
        <Dialog.Content
          className="modal-panel fixed left-1/2 top-1/2 z-[10001] flex max-h-[85vh] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 p-4 outline-none"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <div className="shrink-0">
            <Dialog.Title className="text-16 font-medium text-[var(--confirm-title)]">{t('mekaWorkspaceReview.findJira')}</Dialog.Title>
            <Dialog.Description className="text-13 text-[var(--text-secondary)]">{t('mekaWorkspaceReview.hint')}</Dialog.Description>
          </div>
          <Input
            role="combobox"
            aria-label={t('mekaWorkspaceReview.findJira')}
            aria-controls={issues.length ? listId : undefined}
            aria-autocomplete="list"
            aria-expanded={issues.length > 0}
            aria-activedescendant={active >= 0 && issues[active] ? `${listId}-${issues[active].key}` : undefined}
            value={query}
            maxLength={100}
            onChange={(value) => {
              if (value.trim() !== term) {
                setResponse(null);
                setActive(-1);
              }
              setQuery(value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || !issues.length) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const next = event.key === 'ArrowDown' ? Math.min(active + 1, issues.length - 1)
                  : active < 0 ? issues.length - 1 : Math.max(0, active - 1);
                setActive(next);
                document.getElementById(`${listId}-${issues[next]?.key}`)?.scrollIntoView?.({ block: 'nearest' });
              } else if (event.key === 'Enter' && issues[active]) {
                event.preventDefault();
                select(issues[active]);
              }
            }}
          />
          {status && <p role="status" className="shrink-0 text-13 text-[var(--text-secondary)]">
            {t(`mekaWorkspaceReview.${status}`)}
          </p>}
          {issues.length > 0 && (
            <div id={listId} role="listbox" aria-label={t('mekaWorkspaceReview.findJira')} className="min-h-0 max-h-72 overflow-y-auto">
              {issues.map((issue, index) => (
                <button
                  type="button"
                  key={issue.key}
                  id={`${listId}-${issue.key}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === active}
                  className={`flex min-h-9 w-full items-center gap-2 px-2 text-start text-13 text-[var(--text-primary)] hover:bg-[var(--surface-hover)] ${index === active ? 'bg-[var(--surface-hover)]' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(issue)}
                >
                  <span className="shrink-0 font-medium">{issue.key}</span>
                  <span className="truncate">{issue.summary}</span>
                </button>
              ))}
            </div>
          )}
          <div className="flex shrink-0 justify-end">
            <Dialog.Close asChild><Button size="sm" variant="secondary">{t('mekaWorkspaceReview.close')}</Button></Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
