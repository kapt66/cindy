import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';

import { watchPendingWorkspaceReleases } from '@/features/cc-agent/psbOccupancyRelease';
import { Button } from '@/components/ui/button';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { isSidebarWindow } from '@/lib/sidebarWindow';
import {
  PSB_PENDING_RELEASE_NOTICE_KEY,
  PSB_PENDING_RELEASE_RETAINED_KEY,
} from '../draft/psbPendingReleaseLedger';
import { psbFailureText } from '../psbFailureText';
import {
  dismissPendingReleaseNotice,
  readPendingReleaseNoticeSnapshot,
  retryPendingPsbReleasesEverywhere,
  subscribePendingReleaseNotice,
  type PendingReleaseNoticeItem,
} from './pendingReleaseNoticeStore';

const MAX_REASON_ROWS = 3;

function reasonFor(
  t: ReturnType<typeof useTranslation>['t'],
  item: PendingReleaseNoticeItem,
): { readonly text: string; readonly detail: string | null } {
  const text = psbFailureText(t, item.failure);
  return {
    text,
    detail: item.detail && item.detail !== text ? item.detail : null,
  };
}

function PsbPendingReleaseNoticeHost() {
  const { t } = useTranslation();
  const snapshot = useSyncExternalStore(
    subscribePendingReleaseNotice,
    readPendingReleaseNoticeSnapshot,
    readPendingReleaseNoticeSnapshot,
  );
  const [retrying, setRetrying] = useState(false);
  const [retriedFingerprint, setRetriedFingerprint] = useState<string | null>(null);

  useEffect(() => watchPendingWorkspaceReleases(), []);

  if (snapshot.count === 0 || snapshot.dismissed) return null;

  const retained = retriedFingerprint === snapshot.fingerprint;
  const messageKey = retained
    ? PSB_PENDING_RELEASE_RETAINED_KEY
    : PSB_PENDING_RELEASE_NOTICE_KEY;
  const visibleItems = snapshot.items.slice(0, MAX_REASON_ROWS);
  const hiddenCount = snapshot.count - visibleItems.length;

  const retry = async (): Promise<void> => {
    setRetrying(true);
    try {
      const result = await retryPendingPsbReleasesEverywhere();
      const after = readPendingReleaseNoticeSnapshot();
      setRetriedFingerprint(result.remaining > 0 && after.count > 0 ? after.fingerprint : null);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      data-testid="psb-pending-release-notice-host"
      data-placement="bottom-right"
      className="pointer-events-none fixed bottom-4 right-4 z-50 w-[min(440px,calc(100vw-2rem))]"
    >
      <div className="pointer-events-auto">
        <section
          data-testid="psb-pending-release-notice"
          data-retained={retained ? 'true' : 'false'}
          role="status"
          aria-live="polite"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-2 shadow-[shadow:var(--shadow-menu)]"
        >
          <span className="mt-0.5 inline-flex shrink-0 text-[var(--error-fg)]" aria-hidden>
            <AlertTriangle size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <span
                data-testid="psb-pending-release-count"
                className="mt-px inline-flex min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 font-medium text-[var(--text-secondary)]"
              >
                {snapshot.count}
              </span>
              <p
                data-testid="psb-pending-release-message"
                className="min-w-0 break-words text-13 font-medium leading-[1.54] text-[var(--text-primary)]"
              >
                {t(messageKey)}
              </p>
            </div>
            {visibleItems.length > 0 ? (
              <ul
                data-testid="psb-pending-release-reasons"
                className="mt-1 list-none space-y-0.5 text-12 leading-[1.6] text-[var(--text-secondary)]"
              >
                {visibleItems.map((item) => {
                  const reason = reasonFor(t, item);
                  return (
                    <li
                      key={item.id}
                      data-source={item.source}
                      data-identity={item.identity}
                      data-workspace-id={item.workspaceId ?? undefined}
                      title={item.identity}
                      className="break-words"
                    >
                      <span>{reason.text}</span>
                      {reason.detail ? (
                        <span className="block text-11 text-[var(--text-tertiary)]">
                          {reason.detail}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
                {hiddenCount > 0 ? (
                  <li data-testid="psb-pending-release-more">+{hiddenCount}</li>
                ) : null}
              </ul>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                compact
                loading={retrying}
                onClick={() => void retry()}
              >
                {t('commonUi.retry')}
              </Button>
              <Button
                type="button"
                size="sm"
                compact
                tone="quiet"
                disabled={retrying}
                onClick={dismissPendingReleaseNotice}
              >
                {t('common.dismiss')}
              </Button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export function PsbPendingReleaseNotice() {
  if (isSecondaryWindow() || isSidebarWindow()) return null;
  return <PsbPendingReleaseNoticeHost />;
}
