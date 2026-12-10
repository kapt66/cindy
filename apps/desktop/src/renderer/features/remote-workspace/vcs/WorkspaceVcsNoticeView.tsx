import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, GitBranch, Info, RefreshCw, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import {
  isWorkspaceVcsActionKind,
  workspaceVcsActionIsIrreversible,
  workspaceVcsActionMessageKey,
  workspaceVcsNoticeMessageKey,
  type WorkspaceVcsAction,
  type WorkspaceVcsActionKind,
  type WorkspaceVcsNotice,
} from '../../../../shared/psb-workspace-vcs';
import { psbFailureText } from '../psbFailureText';
import { getPsbRemoteBridge, psbBridgeHasMethod, tryGetPsbRemoteBridge } from '../bridge';
import { clearWorkspaceVcsNoticeState } from './vcsNoticeStore';

export type WorkspaceVcsConfirmRequest = (input: {
  title: string;
  description: string;
  confirmText: string;
  lines?: readonly string[];
}) => Promise<boolean>;

export interface WorkspaceVcsResolvedResult {
  readonly kind: WorkspaceVcsActionKind;
  readonly accepted: boolean;
  readonly operationId: string | null;
}

export interface WorkspaceVcsNoticeViewProps {
  readonly workspaceId: string;
  readonly notice: WorkspaceVcsNotice;
  readonly variant?: 'banner' | 'inline';
  readonly workspaceLabel?: string | null;
  readonly requestConfirm?: WorkspaceVcsConfirmRequest;
  readonly onResolved?: (result: WorkspaceVcsResolvedResult) => void | Promise<void>;
  readonly onDismiss?: () => void;
  readonly readOnly?: boolean;
  readonly readOnlyHint?: string | null;
}

const ACTION_ORDER: readonly WorkspaceVcsActionKind[] = [
  'inspect-vcs',
  'clean-workspace',
  'revert-then-occupy',
  'revert-then-release',
  'revert-vcs',
  'retry',
  'continue',
];

function orderedActions(notice: WorkspaceVcsNotice): readonly WorkspaceVcsAction[] {
  return [...notice.actions]
    .filter((action) => isWorkspaceVcsActionKind(action.kind))
    .filter((action) => action.kind !== 'inspect-vcs' && !workspaceVcsActionIsIrreversible(action.kind))
    .sort((left, right) => ACTION_ORDER.indexOf(left.kind) - ACTION_ORDER.indexOf(right.kind));
}

function projectScopeLines(
  notice: WorkspaceVcsNotice,
  t: ReturnType<typeof useTranslation>['t'],
): readonly string[] {
  return notice.projects.map((project) =>
    t('remoteWorkspace.vcs.projectLine', {
      path: project.pathInWorkspace,
      kind: project.kind || 'vcs',
      changes: String(project.changes),
    }),
  );
}

interface VcsConfirmCopy {
  readonly title: string;
  readonly description: string;
  readonly confirmText: string;
  readonly lines: readonly string[];
}

function buildConfirmCopy(
  notice: WorkspaceVcsNotice,
  kind: WorkspaceVcsActionKind,
  t: ReturnType<typeof useTranslation>['t'],
): VcsConfirmCopy {
  const lines = projectScopeLines(notice, t);
  const summary =
    notice.code === 'WORKSPACE_VCS_DIRTY' && notice.projects.length > 0
      ? t('remoteWorkspace.vcs.projectsSummary', {
          count: String(notice.projects.length),
          changes: String(notice.projects.reduce((sum, project) => sum + project.changes, 0)),
        })
      : '';
  const isClean = kind === 'clean-workspace';
  return {
    title: isClean ? t('remoteWorkspace.vcs.confirm.title') : t(workspaceVcsActionMessageKey(kind)),
    description: [summary, t('remoteWorkspace.vcs.irreversibleNote')]
      .filter((line) => line.length > 0)
      .join(' '),
    confirmText: isClean
      ? t('remoteWorkspace.vcs.confirm.action')
      : t('commonUi.confirmDialog.confirm'),
    lines,
  };
}

function ProjectLines({ notice }: { readonly notice: WorkspaceVcsNotice }): ReactNode {
  const { t } = useTranslation();
  if (notice.projects.length === 0) return null;
  return (
    <ul className="mt-1 list-none space-y-0.5 text-12 leading-[1.6] text-[var(--text-secondary)]">
      {notice.projects.map((project) => (
        <li key={`${String(project.projectId)}:${project.pathInWorkspace}`}>
          {t('remoteWorkspace.vcs.projectLine', {
            path: project.pathInWorkspace,
            kind: project.kind || 'vcs',
            changes: String(project.changes),
          })}
        </li>
      ))}
    </ul>
  );
}

function VcsDetails({
  notice,
  detail,
  loading,
  onRequestDetail,
  disabled,
}: {
  readonly notice: WorkspaceVcsNotice;
  readonly detail: unknown;
  readonly loading: boolean;
  readonly onRequestDetail: () => void;
  readonly disabled: boolean;
}): ReactNode {
  const { t } = useTranslation();
  const hasInspect = notice.actions.some((action) => action.kind === 'inspect-vcs');
  const primitives =
    detail && typeof detail === 'object' && !Array.isArray(detail)
      ? Object.entries(detail as Record<string, unknown>).flatMap(([key, value]) =>
          typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
            ? [`${key}: ${String(value)}`]
            : [],
        )
      : [];
  return (
    <section
      data-testid="workspace-vcs-details"
      aria-label={t('remoteWorkspace.vcs.detailsTitle')}
      className="mt-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-hover)] px-2.5 py-2 text-12 text-[var(--text-secondary)]"
    >
      <div className="font-medium text-[var(--text-primary)]">
        {t('remoteWorkspace.vcs.detailsTitle')}
      </div>
      {hasInspect ? (
        <div className="mt-1.5 flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            compact
            tone="quiet"
            loading={loading}
            disabled={disabled}
            onClick={onRequestDetail}
          >
            {loading ? t('remoteWorkspace.vcs.detailsLoading') : t('remoteWorkspace.vcs.detailsShow')}
          </Button>
        </div>
      ) : null}
      {detail !== null && primitives.length === 0 && !loading ? (
        <div className="mt-1">{t('remoteWorkspace.vcs.detailsEmpty')}</div>
      ) : null}
      {primitives.length > 0 ? (
        <ul className="mt-1 list-none space-y-0.5 font-mono">
          {primitives.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function WorkspaceVcsNoticeView({
  workspaceId,
  notice,
  variant = 'banner',
  workspaceLabel = null,
  requestConfirm,
  onResolved,
  onDismiss,
  readOnly = false,
  readOnlyHint = null,
}: WorkspaceVcsNoticeViewProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<WorkspaceVcsActionKind | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detail, setDetail] = useState<unknown>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [cleaningStarted, setCleaningStarted] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<WorkspaceVcsAction | null>(null);

  const title = notice.messageZh.trim() || t(workspaceVcsNoticeMessageKey(notice.code));
  const advisory = notice.advisory;
  const actions = orderedActions(notice);

  const reportError = useCallback(
    (error: unknown) => {
      toast.error(psbFailureText(t, error));
    },
    [t],
  );

  const runAction = useCallback(
    async (kind: WorkspaceVcsActionKind) => {
      if (kind === 'continue') {
        const continueBridge = tryGetPsbRemoteBridge();
        try {
          if (continueBridge && typeof continueBridge.runWorkspaceVcsAction === 'function') {
            await continueBridge.runWorkspaceVcsAction({ workspaceId, kind });
          }
        } catch {
        }
        clearWorkspaceVcsNoticeState(workspaceId);
        await onResolved?.({ kind, accepted: false, operationId: null });
        onDismiss?.();
        return;
      }
      let bridge;
      try {
        bridge = getPsbRemoteBridge();
      } catch (bridgeError) {
        reportError(bridgeError);
        return;
      }
      if (!psbBridgeHasMethod(bridge, 'runWorkspaceVcsAction')) {
        reportError(new Error('runWorkspaceVcsAction is unavailable in this build'));
        return;
      }
      setBusy(kind);
      try {
        const result = await bridge.runWorkspaceVcsAction({
          workspaceId,
          kind,
          ...(workspaceVcsActionIsIrreversible(kind) ? { confirm: true } : {}),
        });
        if (kind === 'inspect-vcs') {
          setDetail(result.data ?? null);
          setDetailsOpen(true);
        } else if (kind === 'clean-workspace') {
          if (result.accepted) setCleaningStarted(true);
        }
        await onResolved?.({
          kind,
          accepted: result.accepted === true,
          operationId: result.operationId ?? null,
        });
        if (kind === 'clean-workspace' && result.accepted) {
          toast.success(t('remoteWorkspace.vcs.cleanStarted'));
        }
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(null);
        setPendingConfirm(null);
      }
    },
    [onDismiss, onResolved, reportError, t, workspaceId],
  );

  const executeIrreversible = useCallback(
    async (action: WorkspaceVcsAction) => {
      const copy = buildConfirmCopy(notice, action.kind, t);
      if (requestConfirm) {
        const confirmed = await requestConfirm({
          title: copy.title,
          description: copy.description,
          confirmText: copy.confirmText,
          lines: copy.lines,
        });
        if (!confirmed) return;
      }
      await runAction(action.kind);
    },
    [notice, requestConfirm, runAction, t],
  );

  const onActionClick = useCallback(
    (action: WorkspaceVcsAction) => {
      if (readOnly || !isWorkspaceVcsActionKind(action.kind)) return;
      if (workspaceVcsActionIsIrreversible(action.kind)) {
        if (requestConfirm) void executeIrreversible(action);
        else setPendingConfirm(action);
        return;
      }
      void runAction(action.kind);
    },
    [executeIrreversible, readOnly, requestConfirm, runAction],
  );

  const confirmPending = useCallback(async () => {
    const action = pendingConfirm;
    if (!action) return;
    await runAction(action.kind);
  }, [pendingConfirm, runAction]);

  const refresh = useCallback(async () => {
    const bridge = tryGetPsbRemoteBridge();
    if (!psbBridgeHasMethod(bridge, 'refreshWorkspaces')) return;
    try {
      await bridge.refreshWorkspaces({ workspaceIds: [workspaceId] });
      toast.success(t('remoteWorkspace.vcs.refreshed'));
    } catch (error) {
      reportError(error);
    }
  }, [reportError, t, workspaceId]);

  const dismiss = useCallback(async () => {
    if (!advisory) {
      const bridge = tryGetPsbRemoteBridge();
      try {
        if (bridge && psbBridgeHasMethod(bridge, 'runWorkspaceVcsAction')) {
          await bridge.runWorkspaceVcsAction({ workspaceId, kind: 'continue' });
        }
      } catch (error) {
        reportError(error);
        return;
      }
    }
    clearWorkspaceVcsNoticeState(workspaceId);
    onDismiss?.();
  }, [advisory, onDismiss, reportError, workspaceId]);

  const hintKey =
    notice.code === 'WORKSPACE_VCS_DIRTY'
      ? 'remoteWorkspace.vcs.advisoryHint'
      : notice.code === 'WORKSPACE_VCS_UNSUPPORTED'
        ? 'remoteWorkspace.vcs.unsupportedHint'
        : 'remoteWorkspace.vcs.unavailableHint';
  const projectsSummary =
    notice.code === 'WORKSPACE_VCS_DIRTY' && notice.projects.length > 0
      ? t('remoteWorkspace.vcs.projectsSummary', {
          count: String(notice.projects.length),
          changes: String(notice.projects.reduce((sum, project) => sum + project.changes, 0)),
        })
      : null;
  const pendingCopy = pendingConfirm
    ? buildConfirmCopy(notice, pendingConfirm.kind, t)
    : null;

  return (
    <div
      data-testid="workspace-vcs-notice"
      data-advisory={advisory ? 'true' : 'false'}
      data-variant={variant}
      data-read-only={readOnly ? 'true' : undefined}
      className={[
        'flex items-start gap-2 rounded-xl border px-3 py-2',
        advisory
          ? 'border-[var(--border-default)] bg-[var(--surface-elevated)]'
          : 'border-[var(--error-border,var(--border-default))] bg-[var(--surface-elevated)]',
        variant === 'inline' ? 'text-12' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span
        className={[
          'mt-0.5 inline-flex shrink-0',
          advisory ? 'text-[var(--text-secondary)]' : 'text-[var(--error-fg)]',
        ].join(' ')}
        aria-hidden
      >
        {advisory ? <GitBranch size={15} /> : <AlertTriangle size={15} />}
      </span>
      <div className="min-w-0 flex-1">
        <div
          data-testid="workspace-vcs-notice-message"
          role={advisory ? 'status' : 'alert'}
          aria-live={advisory ? 'polite' : 'assertive'}
        >
          <div className="break-words text-13 font-medium leading-[1.54] text-[var(--text-primary)]">
            {workspaceLabel ? (
              <>
                <span data-testid="workspace-vcs-workspace-label">{workspaceLabel}</span>
                <span aria-hidden> · </span>
              </>
            ) : null}
            {title}
          </div>
          <p className="mt-0.5 text-12 leading-[1.6] text-[var(--text-secondary)]">
            {advisory ? t(hintKey) : t('remoteWorkspace.vcs.rejectedHint')}
          </p>
          {projectsSummary ? (
            <p
              data-testid="workspace-vcs-projects-summary"
              className="text-12 leading-[1.6] text-[var(--text-secondary)]"
            >
              {projectsSummary}
            </p>
          ) : null}
        </div>
        <ProjectLines notice={notice} />

        {readOnly ? (
          <p
            data-testid="workspace-vcs-read-only-hint"
            className="mt-1 text-12 leading-[1.6] text-[var(--text-tertiary)]"
          >
            {readOnlyHint ?? t('remoteWorkspace.admin.staleUnavailableAction')}
          </p>
        ) : null}

        {pendingConfirm && pendingCopy ? (
          <section
            data-testid="workspace-vcs-confirm"
            role="group"
            aria-label={pendingCopy.title}
            className="mt-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-hover)] px-2.5 py-2"
          >
            <div className="flex items-center gap-1.5 text-12 font-medium text-[var(--text-primary)]">
              <Info size={13} aria-hidden />
              {pendingCopy.title}
            </div>
            {pendingCopy.lines.length > 0 ? (
              <ul className="mt-1 list-none space-y-0.5 text-12 leading-[1.6] text-[var(--text-secondary)]">
                {pendingCopy.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            <p className="mt-1 text-12 leading-[1.6] text-[var(--text-secondary)]">
              {t('remoteWorkspace.vcs.irreversibleNote')}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                compact
                variant="secondary"
                tone="danger"
                loading={busy === pendingConfirm.kind}
                onClick={() => void confirmPending()}
              >
                {pendingCopy.confirmText}
              </Button>
              <Button
                type="button"
                size="sm"
                compact
                tone="quiet"
                disabled={busy !== null}
                onClick={() => setPendingConfirm(null)}
              >
                {t('remoteWorkspace.vcs.confirm.cancel')}
              </Button>
            </div>
          </section>
        ) : null}

        {cleaningStarted ? (
          <div
            data-testid="workspace-vcs-cleaning"
            className="mt-2 flex flex-wrap items-center gap-2 text-12 text-[var(--text-secondary)]"
          >
            <span>{t('remoteWorkspace.vcs.cleanStarted')}</span>
            <Button type="button" size="sm" compact tone="quiet" onClick={() => void refresh()}>
              <RefreshCw size={12} aria-hidden />
              {t('remoteWorkspace.dialog.refresh')}
            </Button>
          </div>
        ) : null}

        {detailsOpen && !readOnly ? (
          <VcsDetails
            notice={notice}
            detail={detail}
            loading={detailLoading}
            disabled={readOnly || busy !== null}
            onRequestDetail={() => {
              setDetailLoading(true);
              void runAction('inspect-vcs').finally(() => setDetailLoading(false));
            }}
          />
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {actions.map((action) => {
            const label = action.descriptionZh?.trim() || t(workspaceVcsActionMessageKey(action.kind));
            const irreversible = workspaceVcsActionIsIrreversible(action.kind);
            return (
              <Button
                key={action.kind}
                type="button"
                size="sm"
                compact
                variant={irreversible ? 'secondary' : 'primary'}
                tone={irreversible ? 'danger' : 'default'}
                loading={busy === action.kind}
                disabled={readOnly || (busy !== null && busy !== action.kind)}
                onClick={() => onActionClick(action)}
              >
                {label}
              </Button>
            );
          })}
          {!readOnly ? (
            <Button
              type="button"
              size="sm"
              compact
              tone="quiet"
              aria-expanded={detailsOpen}
              onClick={() => {
                const next = !detailsOpen;
                setDetailsOpen(next);
                if (
                  next &&
                  detail === null &&
                  notice.actions.some((action) => action.kind === 'inspect-vcs')
                ) {
                  void runAction('inspect-vcs');
                }
              }}
            >
              {t(detailsOpen ? 'remoteWorkspace.vcs.detailsHide' : 'remoteWorkspace.vcs.detailsShow')}
            </Button>
          ) : null}
          {onDismiss ? (
            <Button
              type="button"
              size="sm"
              compact
              tone="quiet"
              aria-label={t('remoteWorkspace.vcs.dismiss')}
              onClick={() => void dismiss()}
            >
              <X size={12} aria-hidden />
              {t('remoteWorkspace.vcs.dismiss')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
