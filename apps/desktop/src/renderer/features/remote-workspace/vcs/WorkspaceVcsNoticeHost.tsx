import type { ReactNode } from 'react';

import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  clearWorkspaceVcsNoticeState,
  useWorkspaceVcsNotices,
  type WorkspaceVcsNoticeState,
} from './vcsNoticeStore';
import { WorkspaceVcsNoticeView } from './WorkspaceVcsNoticeView';

function latestNoticeState(
  states: readonly WorkspaceVcsNoticeState[],
): WorkspaceVcsNoticeState | null {
  let latest: WorkspaceVcsNoticeState | null = null;
  for (const state of states) {
    if (!latest || state.revision >= latest.revision) latest = state;
  }
  return latest;
}

export function WorkspaceVcsNoticeHost() {
  const notices = useWorkspaceVcsNotices();
  const { confirm } = useConfirmDialog();
  const latest = latestNoticeState(notices);
  if (!latest) return null;

  return (
    <div
      data-testid="workspace-vcs-notice-host"
      data-placement="bottom-right"
      className="pointer-events-none fixed bottom-4 right-4 z-40 w-[min(440px,calc(100vw-2rem))]"
    >
      <div className="pointer-events-auto">
        <WorkspaceVcsNoticeView
          workspaceId={latest.workspaceId}
          workspaceLabel={latest.workspaceLabel}
          notice={latest.notice}
          variant="banner"
          requestConfirm={async (input) =>
            confirm({
              title: input.title,
              description: input.description,
              confirmText: input.confirmText,
              confirmVariant: 'destructive',
              content:
                input.lines && input.lines.length > 0 ? (
                  <ul className="mt-1 space-y-1 text-13 text-[var(--text-secondary)]">
                    {input.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : undefined,
              describeContent: true,
            })
          }
          onDismiss={() => {
            clearWorkspaceVcsNoticeState(latest.workspaceId);
          }}
        />
      </div>
    </div>
  );
}
