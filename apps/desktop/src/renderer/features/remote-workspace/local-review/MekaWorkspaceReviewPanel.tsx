import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ui/error-notice';
import { Select } from '@/components/ui/select';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { get as getMekaReviewSession } from '@/lib/sessionService';
import { hasMekaAssistantBinding } from '../../../../shared/mekaAssistantSession';
import type { MekaWorkspaceGitReviewPreview, MekaWorkspaceGitReviewRequest } from '../../../../shared/meka-workspace-git-review';
import type {
  MekaWorkspaceP4ReviewResult,
  MekaWorkspaceReviewFailure,
  MekaWorkspaceReviewIssue,
  MekaWorkspaceReviewLink,
  MekaWorkspaceReviewReadBridge,
  MekaWorkspaceReviewReadResult,
} from '../../../../shared/meka-workspace-review';
import { MekaWorkspaceReviewJiraDialog } from './MekaWorkspaceReviewJiraDialog';

export type MekaWorkspaceReviewTarget = {
  readonly id: string;
  readonly repoKey: string;
  readonly label: string;
} & ({ readonly kind: 'p4' } | (
  { readonly kind: 'git' } & ({ readonly role: 'root' } | { readonly role: 'child'; readonly submodulePath: string })
));

export interface MekaWorkspaceReviewPreview {
  readonly id: string;
  readonly canApply: boolean;
  readonly current: readonly string[];
  readonly overwrite: readonly string[];
}

export interface MekaWorkspaceReviewRecord {
  readonly id: string;
  readonly label: string;
  readonly canCleanup: boolean;
}

export interface MekaWorkspaceReviewExecutionPort {
  readonly targets: readonly MekaWorkspaceReviewTarget[];
  readonly records: readonly MekaWorkspaceReviewRecord[];
  preview(input: { readonly sessionId: string; readonly jiraKey: string; readonly linkId: string; readonly targetId: string }): Promise<MekaWorkspaceReviewPreview | null>;
  apply(input: { readonly sessionId: string; readonly previewId: string }): Promise<MekaWorkspaceReviewRecord | null>;
  cleanup(input: { readonly sessionId: string; readonly recordId: string }): Promise<boolean>;
}

export interface MekaWorkspaceReviewPanelProps {
  readonly sessionId: string;
  readonly execution?: MekaWorkspaceReviewExecutionPort | null;
}

function mekaReviewApi() {
  return (window as unknown as { electronAPI?: {
    mekaWorkspaceReview?: MekaWorkspaceReviewReadBridge;
    mekaWorkspaceGitReview?: { preview(input: MekaWorkspaceGitReviewRequest): Promise<MekaWorkspaceGitReviewPreview> };
  } }).electronAPI;
}

function mekaReviewTargetForLink(
  link: MekaWorkspaceReviewLink,
  targets: readonly MekaWorkspaceReviewTarget[],
): MekaWorkspaceReviewTarget | null {
  const matches = targets.filter((target) => target.kind === link.kind && target.repoKey === link.repoKey);
  return matches.length === 1 ? matches[0] ?? null : null;
}

function mekaP4PreviewStatus(result: MekaWorkspaceP4ReviewResult | { kind: 'failure'; reason: MekaWorkspaceReviewFailure } | null) {
  if (!result || result.kind === 'p4-preview') return null;
  switch (result.reason) {
    case 'not-configured': return 'p4NotConfigured';
    case 'approval-unverified': return 'p4RevisionUnavailable';
    case 'shelf-incomplete': return 'p4ShelfIncomplete';
    case 'target-mismatch': return 'targetUnavailable';
    case 'revision-mismatch': return 'revisionUnavailable';
    case 'not-linked': return 'p4NotLinked';
    default: return result.reason;
  }
}

export function MekaWorkspaceReviewPanel(props: MekaWorkspaceReviewPanelProps) {
  return <MekaWorkspaceReviewContent key={props.sessionId} {...props} />;
}

function MekaWorkspaceReviewContent({ sessionId, execution }: MekaWorkspaceReviewPanelProps) {
  const { t } = useTranslation();
  const api = mekaReviewApi();
  const bridge = typeof api?.mekaWorkspaceReview?.read === 'function' && typeof api.mekaWorkspaceReview.cancel === 'function'
    ? api.mekaWorkspaceReview : null;
  const mekaGitBridge = typeof api?.mekaWorkspaceGitReview?.preview === 'function' ? api.mekaWorkspaceGitReview : null;
  const [issue, setIssue] = useState<MekaWorkspaceReviewIssue | null>(null);
  const [response, setResponse] = useState<MekaWorkspaceReviewReadResult | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [revision, setRevision] = useState<MekaWorkspaceReviewReadResult | null>(null);
  const [mekaBindings, setMekaBindings] = useState<readonly string[] | 'not-configured' | 'unavailable' | null>(null);
  const [mekaBoundId, setMekaBoundId] = useState('');
  const [mekaGitPreview, setMekaGitPreview] = useState<MekaWorkspaceGitReviewPreview | null>(null);
  const [mekaP4Preview, setMekaP4Preview] = useState<MekaWorkspaceP4ReviewResult |
    { kind: 'failure'; reason: MekaWorkspaceReviewFailure } | null>(null);
  const mekaP4Pending = useRef<string | null>(null);
  const [preview, setPreview] = useState<{ result: MekaWorkspaceReviewPreview; exec: MekaWorkspaceReviewExecutionPort; targetId: string } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const [lastRecord, setLastRecord] = useState<MekaWorkspaceReviewRecord | null>(null);
  const [cleaned, setCleaned] = useState<ReadonlySet<string>>(() => new Set());
  const [cleanupId, setCleanupId] = useState<string | null>(null);
  const busy = useRef(false);
  const epoch = useRef(0);
  useEffect(() => () => { epoch.current += 1; }, []);
  useEffect(() => () => {
    const requestId = mekaP4Pending.current;
    if (requestId) void bridge?.cancel(requestId).catch(() => undefined);
  }, [bridge]);

  useEffect(() => {
    if (!issue || !bridge) return;
    const requestId = crypto.randomUUID();
    let current = true;
    void bridge.read({ kind: 'links', sessionId, jiraKey: issue.key, requestId }).then(
      (result) => { if (current) setResponse(result); },
      () => { if (current) setResponse({ kind: 'failure', reason: 'unavailable' }); },
    );
    return () => {
      current = false;
      void bridge.cancel(requestId).catch(() => undefined);
    };
  }, [sessionId, issue, bridge, readAttempt]);

  const links = response?.kind === 'links' ? response.links : [];
  const link = links.find((entry) => entry.id === selected);
  const gitLinkId = execution && link?.kind === 'git' ? link.id : null;
  useEffect(() => {
    if (!issue || !gitLinkId || !bridge) return;
    const requestId = crypto.randomUUID();
    let current = true;
    void bridge.read({ kind: 'links', sessionId, jiraKey: issue.key, linkId: gitLinkId, requestId }).then(
      (value) => { if (current) setRevision(value); },
      () => { if (current) setRevision({ kind: 'failure', reason: 'unavailable' }); },
    );
    return () => {
      current = false;
      void bridge.cancel(requestId).catch(() => undefined);
    };
  }, [bridge, gitLinkId, issue, sessionId]);
  useEffect(() => {
    const router = window.electronAPI?.mekaSettings?.router;
    if (link?.kind !== 'git' || !mekaGitBridge || !router) return;
    const owner = getDataOwnerGeneration();
    let active = true;
    const current = () => active && isDataOwnerGenerationCurrent(owner);
    void (async () => {
      try {
        const session = await getMekaReviewSession(sessionId);
        if (!current()) return;
        const projectId = hasMekaAssistantBinding(session) && !session.remoteHostId &&
          !session.deviceLinkDeviceId && !session.agentDeviceId ? session.mekaProjectId : null;
        if (!projectId) {
          setMekaBindings('not-configured');
          return;
        }
        const ids = [...new Set((await router.getProjectBindings(projectId)).filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
        if (!current()) return;
        const configured = ids.length === 0 || (await router.get()).configured;
        if (current()) setMekaBindings(configured ? ids : 'not-configured');
      } catch {
        if (current()) setMekaBindings('unavailable');
      }
    })();
    return () => { active = false; };
  }, [mekaGitBridge, link?.kind, sessionId]);
  const target = link && execution ? mekaReviewTargetForLink(link, execution.targets) : null;
  const resolved = revision?.kind === 'links' ? revision.links[0] : null;
  const pinned = link?.kind === 'git' && resolved?.kind === 'git' && resolved.id === link.id &&
    resolved.iid === link.iid && resolved.repoKey === link.repoKey && Boolean(resolved.baseSha && resolved.headSha);
  const mekaBoundIds = typeof mekaBindings === 'string' ? [] : mekaBindings ?? [];
  const mekaReadTarget = mekaBoundIds.length === 1 ? mekaBoundIds[0] : mekaBoundIds.find((id) => id === mekaBoundId);
  const mekaPrepareWritable = Boolean(execution && issue && target && pinned);
  const mekaPrepareP4 = Boolean(bridge && issue && link?.kind === 'p4');
  const prepareEnabled = mekaPrepareP4 || mekaPrepareWritable || Boolean(mekaGitBridge && issue && link?.kind === 'git' && mekaReadTarget);
  const currentPreview = preview && preview.exec === execution && preview.targetId === target?.id ? preview.result : null;
  const mekaCanApply = link?.kind === 'git' && currentPreview?.canApply === true && typeof execution?.apply === 'function';
  const mekaPreviewStatus = mekaGitPreview?.kind === 'unavailable' ? mekaGitPreview.reason === 'version-missing' ? 'revisionUnavailable'
      : mekaGitPreview.reason === 'repository-mismatch' || mekaGitPreview.reason === 'unsupported-scope' ? 'targetUnavailable'
      : mekaGitPreview.reason === 'inspection-failed' ? 'actionFailed'
      : mekaGitPreview.reason === 'unavailable' ? 'previewUnavailable'
      : mekaGitPreview.reason
    : typeof mekaBindings === 'string' ? mekaBindings
    : !mekaGitBridge && !execution ? 'unsupported'
    : mekaBindings === null && mekaGitBridge && window.electronAPI?.mekaSettings?.router ? 'loading'
    : 'targetUnavailable';
  const records = [...(execution?.records ?? [])];
  if (lastRecord && !records.some((record) => record.id === lastRecord.id)) records.unshift(lastRecord);
  const visibleRecords = link?.kind === 'p4' ? [] : records.filter((record) => !cleaned.has(record.id));
  const mekaP4Status = link?.kind === 'p4' ? (working ? 'loading' : mekaP4PreviewStatus(mekaP4Preview)) : null;
  const mekaPreviewTargetLabel = mekaPrepareWritable ? target?.label : mekaReadTarget;
  const readStatus = issue && (
    response === null ? 'loading'
    : response.kind === 'failure' ? response.reason
    : response.kind === 'links' && !response.tracked ? 'untracked'
    : links.length === 0 ? 'emptyLinks' : null
  );

  function resetPreview() {
    epoch.current += 1;
    setPreview(null);
    setMekaGitPreview(null);
    setMekaP4Preview(null);
    setConfirmed(false);
    setError(false);
  }

  async function run(work: (current: () => boolean) => Promise<void>) {
    if (busy.current) return;
    const generation = epoch.current;
    const owner = getDataOwnerGeneration();
    const current = () => generation === epoch.current && isDataOwnerGenerationCurrent(owner);
    busy.current = true;
    setWorking(true);
    setError(false);
    try {
      await work(current);
    } catch {
      if (current()) setError(true);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col text-[var(--text-primary)]" aria-label={t('mekaWorkspaceReview.title')}>
      {bridge && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 pt-3 pb-2">
          {issue ? (
            <p className="min-w-0 flex-1 basis-48 break-words text-13">
              <span className="font-medium">{issue.key}</span> · {issue.summary}
            </p>
          ) : (
            <p className="min-w-0 flex-1 basis-48 text-13 text-[var(--text-secondary)]">
              {t('mekaWorkspaceReview.chooseIssue')}
            </p>
          )}
          <fieldset disabled={working} className="min-w-0">
            <MekaWorkspaceReviewJiraDialog bridge={bridge} sessionId={sessionId} onChoose={(selection) => {
              setResponse(null);
              setSelected(null);
              setRevision(null);
              setMekaBindings(null);
              setMekaBoundId('');
              setIssue(selection);
              resetPreview();
            }} />
          </fieldset>
        </div>
      )}
      <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
        {!bridge && <p role="status" className="text-12 text-[var(--text-secondary)]">{t('mekaWorkspaceReview.unsupported')}</p>}
        {readStatus && (response?.kind === 'failure' ? (
          <ErrorNotice role="alert" message={t(`mekaWorkspaceReview.${readStatus}`)} actions={
            <Button size="sm" variant="secondary" onClick={() => {
              setResponse(null);
              setReadAttempt((value) => value + 1);
            }}>{t('mekaWorkspaceReview.retry')}</Button>
          } />
        ) : <p role="status" className="text-13 text-[var(--text-secondary)]">{t(`mekaWorkspaceReview.${readStatus}`)}</p>)}
        {links.length > 0 && (
          <fieldset disabled={working} className="min-w-0 space-y-1">
            <legend className="text-13 font-medium">{t('mekaWorkspaceReview.linked')}</legend>
            {links.map((entry) => {
              const binding = execution ? mekaReviewTargetForLink(entry, execution.targets) : null;
              const kind = entry.kind === 'p4' ? 'p4' : binding?.kind === 'git' ? binding.role : 'git';
              return (
                <label key={entry.id} className="flex min-h-9 items-center gap-2 py-1 text-13">
                  <input type="radio" name={`meka-review-${sessionId}`} checked={selected === entry.id} onChange={() => {
                    setSelected(entry.id);
                    setRevision(null);
                    if (entry.kind !== 'git') {
                      setMekaBindings(null);
                      setMekaBoundId('');
                    }
                    resetPreview();
                  }} />
                  <span className="min-w-0 break-words">
                    {t(`mekaWorkspaceReview.${kind}`)} · {entry.repoKey} #{entry.kind === 'p4' ? entry.reviewId : entry.iid} · {entry.title}
                    {binding && <span className="text-[var(--text-secondary)]"> · {binding.label}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
        {link?.kind === 'git' && mekaBoundIds.length > 1 && !mekaPrepareWritable && (
          <Select
            label={t('remoteWorkspace.admin.mekaBoundInstances')}
            size="compact"
            value={mekaBoundId}
            options={mekaBoundIds.map((id) => ({ value: id, label: id }))}
            disabled={working}
            onValueChange={(id) => { setMekaBoundId(id); resetPreview(); }}
          />
        )}
        {link?.kind === 'git' && mekaPreviewTargetLabel && (
          <p className="break-words text-12 text-[var(--text-secondary)]">
            {t('mekaWorkspaceReview.previewTarget', { target: mekaPreviewTargetLabel })}
          </p>
        )}
        {link?.kind === 'git' && (!prepareEnabled || mekaGitPreview?.kind === 'unavailable') &&
          <p role="status" className="text-12 text-[var(--text-secondary)]">
            {t(`mekaWorkspaceReview.${mekaPreviewStatus}`)}
          </p>}
        {mekaP4Status && (
          <p role="status" className="text-12 text-[var(--text-secondary)]">{t(`mekaWorkspaceReview.${mekaP4Status}`)}</p>
        )}
        {error && <ErrorNotice role="alert" message={t('mekaWorkspaceReview.actionFailed')} />}
        {link?.kind === 'p4' && mekaP4Preview?.kind === 'p4-preview' && (
          <div className="space-y-2 text-13">
            <p role="status" className="text-[var(--text-secondary)]">{t('mekaWorkspaceReview.readOnlyPreview')}</p>
            <p className="break-words">{t('mekaWorkspaceReview.p4Version', {
              review: mekaP4Preview.reviewId, version: mekaP4Preview.reviewVersion, shelf: mekaP4Preview.shelfChange,
            })}</p>
            <p className="break-all font-mono text-12">{mekaP4Preview.depot}</p>
            <MekaWorkspaceReviewChanges title={t('mekaWorkspaceReview.p4ShelfFiles')}
              paths={mekaP4Preview.files.map(({ depotFile, action }) =>
                `${t(`mekaWorkspaceReview.${action === 'edit' ? 'modify' : action}File`)} · ${depotFile}`)} />
          </div>
        )}
        {mekaGitPreview?.kind === 'preview' && (
          <div className="space-y-2 text-13">
            <p role="status" className="text-[var(--text-secondary)]">{t('mekaWorkspaceReview.readOnlyPreview')}</p>
            <p className="break-all font-mono text-12">{mekaGitPreview.version.baseSha} → {mekaGitPreview.version.headSha}</p>
            <MekaWorkspaceReviewChanges title={t('mekaWorkspaceReview.current')}
              paths={mekaGitPreview.changes.map(({ path, status }) => `${status} · ${path}`)} />
            <MekaWorkspaceReviewChanges title={t('mekaWorkspaceReview.overwrite')}
              paths={mekaGitPreview.files.map(({ path, action, conflict }) =>
                `${t(`mekaWorkspaceReview.${action}File`)} · ${path}${conflict ? ` · ${t('mekaWorkspaceReview.fileConflict')}` : ''}`)} />
          </div>
        )}
        {currentPreview && (
          <div className="space-y-2 text-13">
            {!mekaCanApply && <p role="status" className="text-[var(--text-secondary)]">{t('mekaWorkspaceReview.readOnlyPreview')}</p>}
            <MekaWorkspaceReviewChanges title={t('mekaWorkspaceReview.current')} paths={currentPreview.current} />
            <MekaWorkspaceReviewChanges title={t('mekaWorkspaceReview.overwrite')} paths={currentPreview.overwrite} />
          </div>
        )}
        {visibleRecords.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-13 font-medium">{t('mekaWorkspaceReview.records')}</h4>
            {visibleRecords.map((record) => (
              <div key={record.id} className="flex flex-wrap items-center justify-between gap-2 text-13">
                <span>{record.label}</span>
                <Button size="sm" variant="secondary" disabled={working || !execution || !record.canCleanup} onClick={() => {
                  if (cleanupId !== record.id) {
                    setCleanupId(record.id);
                    return;
                  }
                  void run(async (current) => {
                    if (!await execution?.cleanup({ sessionId, recordId: record.id })) throw new Error();
                    if (current()) {
                      setCleaned((prior) => new Set([...prior, record.id]));
                      setCleanupId(null);
                    }
                  });
                }}>{t(cleanupId === record.id ? 'mekaWorkspaceReview.confirmCleanup' : 'mekaWorkspaceReview.cleanup')}</Button>
              </div>
            ))}
          </div>
        )}
      </div>
      {prepareEnabled && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--border-default)] px-3 py-2">
        <Button size="sm" variant="secondary" disabled={!prepareEnabled || working} onClick={() => {
          if (!issue || !link) return;
          resetPreview();
          void run(async (current) => {
            if (link.kind === 'p4' && bridge) {
              const requestId = crypto.randomUUID();
              mekaP4Pending.current = requestId;
              try {
                const result = await bridge.read({ kind: 'p4-revision', sessionId, jiraKey: issue.key, linkId: link.id, requestId });
                if (!current()) return;
                if (result.kind === 'p4-preview') {
                  setMekaP4Preview(result.canApply === false && result.reviewId === link.reviewId ? result :
                    { kind: 'p4-unavailable', reason: 'target-mismatch' });
                } else {
                  setMekaP4Preview(result.kind === 'p4-unavailable' || result.kind === 'failure' ? result :
                    { kind: 'failure', reason: 'unavailable' });
                }
              } finally {
                mekaP4Pending.current = null;
              }
            } else if (link.kind === 'git' && mekaPrepareWritable && execution && target) {
              const result = await execution.preview({ sessionId, jiraKey: issue.key, linkId: link.id, targetId: target.id });
              if (!result) throw new Error();
              if (current()) setPreview({ result, exec: execution, targetId: target.id });
            } else if (link.kind === 'git' && mekaGitBridge && mekaReadTarget) {
              const result = await mekaGitBridge.preview({ sessionId, jiraKey: issue.key, linkId: link.id, targetId: mekaReadTarget });
              if (current()) setMekaGitPreview(result.kind === 'preview' &&
                (result.version.reviewId !== link.iid || result.version.repositoryKey !== link.repoKey)
                ? { kind: 'unavailable', reason: 'repository-mismatch' } : result);
            }
          });
        }}>{t('mekaWorkspaceReview.preview')}</Button>
        {mekaCanApply && <Button size="sm" disabled={working} onClick={() => {
          if (!mekaCanApply || !currentPreview || !execution) return;
          if (!confirmed) {
            setConfirmed(true);
            return;
          }
          void run(async (current) => {
            setPreview(null);
            setConfirmed(false);
            const result = await execution.apply({ sessionId, previewId: currentPreview.id });
            if (!result) throw new Error();
            if (current()) setLastRecord(result);
          });
        }}>{t(confirmed ? 'mekaWorkspaceReview.confirmApply' : 'mekaWorkspaceReview.apply')}</Button>}
      </div>}
    </section>
  );
}

function MekaWorkspaceReviewChanges({ title, paths }: { readonly title: string; readonly paths: readonly string[] }) {
  return (
    <div>
      <h4 className="font-medium">{title} ({paths.length})</h4>
      {paths.length > 0 && <ul className="mt-1 space-y-1">
        {paths.map((file) => <li key={file} className="break-all text-[var(--text-secondary)]">{file}</li>)}
      </ul>}
    </div>
  );
}
