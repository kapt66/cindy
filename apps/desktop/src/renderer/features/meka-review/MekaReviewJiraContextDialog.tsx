import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { redactSubmitErrorText } from '../../../shared/meka-submit-error';
import { MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH, type MekaReviewJiraContext, type MekaReviewJiraContextCandidate,
  type MekaReviewJiraContextRequest, type MekaReviewJiraContextResult } from '../../../shared/meka-review-submit';
import { formatMekaReviewTechnicalError } from './errorFormatting';

function feedback(error: unknown) {
  return formatMekaReviewTechnicalError(error) ||
    redactSubmitErrorText(extractIpcError(error)?.message ?? (error instanceof Error ? error.message : ''));
}

export function initialJiraContextSelection(context: MekaReviewJiraContext) {
  const available = new Set(context.candidates.filter(row => row.contextKey !== context.primary?.contextKey).map(row => row.contextKey));
  const keys = context.selection?.selectedKeys ?? [];
  return { keys: new Set(keys.filter(key => available.has(key))), stale: keys.filter(key => !available.has(key)).length };
}

const typeLabel = (kind: MekaReviewJiraContextCandidate['kind']) => kind === 'p4_swarm' ? 'P4' : 'GitLab';
const badge = 'rounded-full bg-[var(--surface)] px-2 py-0.5 text-12 text-[var(--text-secondary)]';

export function MekaReviewJiraContextDialog({ request, load, save, cancel, onClose }: {
  request: MekaReviewJiraContextRequest;
  load(requestId: string): Promise<MekaReviewJiraContext>;
  save(requestId: string, selectedKeys: string[], options?: { reason?: string }): Promise<MekaReviewJiraContextResult>;
  cancel(requestId: string): Promise<MekaReviewJiraContextResult>;
  onClose(): void;
}) {
  const { t, i18n } = useTranslation();
  const reasonId = useId();
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [context, setContext] = useState<MekaReviewJiraContext>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState(new Set<string>());
  const [stale, setStale] = useState(0);
  const [kind, setKind] = useState('all');
  const [repo, setRepo] = useState('all');
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const submitted = useRef(false);
  const isRestart = request.mode === 'restart';
  const confirmKey = isRestart
    ? 'mekaReviewJiraContext.restart'
    : request.mode === 'takeover' || request.takeoverAssignee
      ? 'mekaReviewJiraContext.takeover'
      : request.mode === 'claim' || request.claimIfUnassigned
        ? 'mekaReviewJiraContext.claim'
        : 'mekaReviewJiraContext.confirm';

  useEffect(() => {
    let current = true;
    setLoadError(undefined);
    setContext(undefined);
    void load(request.requestId).then(data => {
      if (!current) return;
      const initial = initialJiraContextSelection(data);
      setSelection(initial.keys);
      setStale(initial.stale);
      setContext(data);
    }, error => {
      if (current) setLoadError(feedback(error));
    });
    return () => { current = false; };
  }, [attempt, load, request.requestId]);

  const keyword = search.trim().toLocaleLowerCase();
  const candidates = (context?.candidates ?? []).filter(row => row.contextKey !== context?.primary?.contextKey);
  const repos = [...new Set(candidates.filter(row => kind === 'all' || row.kind === kind).map(row => row.repoKey))];
  const visible = candidates.filter(row => (kind === 'all' || row.kind === kind) &&
    (repo === 'all' || row.repoKey === repo) && (!keyword ||
      [row.title, row.anchorLabel, row.externalId, row.submitterName, row.submitterEmail].some(value => value?.toLocaleLowerCase().includes(keyword))));
  const selectAllSize = new Set([...selection, ...visible.map(row => row.contextKey)]).size;
  const canSelectAll = !!context && visible.length > 0 && selectAllSize <= context.maxSelection;
  const formatDate = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });

  const close = () => {
    if (submitted.current) return;
    onClose();
    void cancel(request.requestId).catch(() => undefined);
  };
  const confirm = async () => {
    if (submitted.current || !context || selection.size > context.maxSelection) return;
    submitted.current = true;
    setSaving(true);
    const owner = getDataOwnerGeneration();
    try {
      const trimmedReason = isRestart ? reason.trim() : '';
      const result = trimmedReason
        ? await save(request.requestId, [...selection], { reason: trimmedReason })
        : await save(request.requestId, [...selection]);
      if (!isDataOwnerGenerationCurrent(owner)) return;
      if (result.confirmed) {
        onClose();
        toast.success(t('mekaReviewJiraContext.saved'));
      } else {
        toast.error(t('mekaReviewJiraContext.saveFailed'));
      }
    } catch (error) {
      if (isDataOwnerGenerationCurrent(owner)) {
        toast.error([feedback(error), t('mekaReviewJiraContext.saveFailed')].filter(Boolean).join('\n'));
      }
    } finally {
      submitted.current = false;
      setSaving(false);
    }
  };

  return <ConfirmDialog open maxWidth={760} autoFocusConfirm={false} restoreFocusTarget={() => opener}
    onOpenChange={open => { if (!open) close(); }} title={t('mekaReviewJiraContext.title')}
    description={t('mekaReviewJiraContext.description')}
    confirmText={t(confirmKey)}
    loading={saving} confirmDisabled={!context || selection.size > context.maxSelection}
    onConfirm={() => void confirm()}
    content={<div className="flex min-h-40 flex-col gap-3 text-start">
      {loadError !== undefined ? <div role="alert" className="space-y-2 py-4">
        <p className="whitespace-pre-wrap text-13 text-[var(--text-primary)]">{loadError || t('mekaReviewJiraContext.loadFailed')}</p>
        <Button size="sm" variant="secondary" onClick={() => setAttempt(current => current + 1)}>{t('mekaReviewJiraContext.retry')}</Button>
      </div> : !context ? <div role="status" aria-label={t('mekaReviewJiraContext.loading')} className="space-y-2">
        {(request.jiraKeyHint || request.titleHint) && <p className="text-13 text-[var(--text-secondary)]">{[request.jiraKeyHint, request.titleHint].filter(Boolean).join(' · ')}</p>}
        {[1, 2, 3].map(index => <div key={index} className="h-9 rounded-md bg-[var(--surface)]" />)}
      </div> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-13 text-[var(--text-primary)]">
            {context.jiraKey || request.jiraKeyHint}
          </span>
          <span className={badge + ' tabular-nums'} aria-live="polite">
            {t('mekaReviewJiraContext.count', { total: 1 + selection.size, selected: selection.size, max: context.maxSelection })}
          </span>
        </div>
        {stale > 0 && <p className="text-12 text-[var(--text-secondary)]">{t('mekaReviewJiraContext.stale', { missing: stale })}</p>}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Select label={t('mekaReviewJiraContext.kind')} value={kind} width="full" size="compact" disabled={saving}
            onValueChange={value => { setKind(value); setRepo('all'); }}
            options={[{ value: 'all', label: t('mekaReviewJiraContext.all') }, { value: 'p4_swarm', label: 'P4' }, { value: 'gitlab_mr', label: 'GitLab' }]} />
          <Select label={t('mekaReviewJiraContext.repositories')} value={repo} width="full" size="compact" disabled={saving} onValueChange={setRepo}
            options={[{ value: 'all', label: t('mekaReviewJiraContext.allRepos') }, ...repos.map(key => ({ value: key, label: key }))]} />
          <Input value={search} placeholder={t('mekaReviewJiraContext.search')} aria-label={t('mekaReviewJiraContext.search')}
            disabled={saving} onChange={setSearch} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={saving || selection.size === 0}
            onClick={() => setSelection(new Set())}>{t('mekaReviewJiraContext.currentOnly')}</Button>
          <Button size="sm" variant="secondary" disabled={saving || !canSelectAll}
            onClick={() => setSelection(new Set([...selection, ...visible.map(row => row.contextKey)]))}>{t('mekaReviewJiraContext.selectAll')}</Button>
          {selectAllSize > context.maxSelection && <span className="text-12 text-[var(--text-secondary)]">
            {t('mekaReviewJiraContext.limit', { max: context.maxSelection })}
          </span>}
        </div>
        <ul className="max-h-[38vh] divide-y divide-[var(--border-default)] overflow-y-auto rounded-lg border border-[var(--border-default)]">
          {[{ row: context.primary, primary: true }, ...visible.map(row => ({ row, primary: false }))].map(({ row, primary }) => {
            const selected = primary || (row !== null && selection.has(row.contextKey));
            const updatedAt = row?.updatedAt;
            const date = updatedAt == null ? null : new Date(updatedAt < 1e12 ? updatedAt * 1000 : updatedAt);
            const title = row?.title || (primary ? request.titleHint : undefined);
            return <li key={primary ? 'current' : `related:${row?.contextKey}`} className={primary ? 'bg-[var(--surface)]' : undefined}>
              <label className="flex items-start gap-3 px-3 py-2.5 text-13">
                <input className="mt-1" type="checkbox" checked={selected}
                  disabled={primary || saving || (!selected && selection.size >= context.maxSelection)}
                  onChange={primary || row === null ? undefined : event => {
                    const checked = event.currentTarget.checked;
                    setSelection(current => {
                      const next = new Set(current);
                      if (!checked) next.delete(row.contextKey);
                      else if (next.size < context.maxSelection) next.add(row.contextKey);
                      return next;
                    });
                  }} />
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    {primary && <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-12 font-medium text-[var(--text-primary)]">{t('mekaReviewJiraContext.primaryRequired')}</span>}
                    {row && <span className={badge}>{typeLabel(row.kind)}</span>}
                    {row && <span className="text-[var(--text-secondary)]">{row.repoKey}</span>}
                    {(row?.anchorLabel || title) && <span className="font-medium text-[var(--text-primary)]">{[row?.anchorLabel, title].filter(Boolean).join(' · ')}</span>}
                    {!primary && row?.isExplicitRelated && <span className={badge}>{t('mekaReviewJiraContext.related')}</span>}
                  </span>
                  {row && <span className="flex flex-wrap items-center gap-2 text-12 text-[var(--text-secondary)]">
                    <span>{row.submitterName || row.submitterEmail}</span>
                    {(row.stageLabel || row.pipelineStage) && <span className={badge}>{row.stageLabel || row.pipelineStage}</span>}
                    {date && Number.isFinite(date.getTime()) && <time className="tabular-nums" dateTime={date.toISOString()}>{formatDate.format(date)}</time>}
                  </span>}
                </span>
              </label>
            </li>;
          })}
          {visible.length === 0 && <li className="p-3 text-13 text-[var(--text-secondary)]">{t('mekaReviewJiraContext.empty')}</li>}
        </ul>
        {isRestart && <div className="space-y-1.5">
          <label htmlFor={reasonId} className="block text-13 font-medium text-[var(--text-primary)]">
            {t('mekaReviewJiraContext.restartReason')}
          </label>
          <textarea id={reasonId}
            className="block w-full resize-none rounded-xl border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2 text-13 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            rows={3} maxLength={MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH} disabled={saving} value={reason}
            onChange={event => setReason(event.target.value)}
            placeholder={t('mekaReviewJiraContext.restartReasonPlaceholder')}
            aria-describedby={reasonId + '-count'} />
          <p id={reasonId + '-count'} className="text-right text-12 tabular-nums text-[var(--text-secondary)]">
            {reason.length} / {MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH}
          </p>
        </div>}
      </>}
    </div>} />;
}
