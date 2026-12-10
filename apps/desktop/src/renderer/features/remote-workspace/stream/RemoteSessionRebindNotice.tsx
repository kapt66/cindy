import { RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function RemoteSessionRebindNotice({
  onDismiss,
  className,
}: {
  onDismiss: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      data-testid="remote-session-rebound-notice"
      className={[
        'flex w-full select-none items-center gap-1.5 rounded-md px-2.5 py-1.5',
        'border border-[var(--border-default)] bg-[var(--surface-elevated)]',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <RefreshCw
        size={13}
        className="shrink-0 text-[var(--text-secondary)]"
        aria-hidden
      />
      <span className="min-w-0 flex-1 break-words text-12 leading-[1.667] text-[var(--text-secondary)]">
        {t('remoteWorkspace.session.reboundNotice')}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('remoteWorkspace.session.reboundNoticeDismiss')}
        className="shrink-0 text-[var(--text-tertiary)] transition-opacity hover:opacity-70"
      >
        <X size={12} />
      </button>
    </div>
  );
}
