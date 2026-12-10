import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { extractIpcError } from '@/utils/ipcError';
import { readUnverifiedPsbProjectRepos, type PsbRemoteProject, type PsbRemoteProjectTemplate } from '../../../shared/psb-remote-project';

const copy = 'newChat.remoteProject';
const dirtyCode = 'PROJECT_HAS_UNCOMMITTED_CHANGES';
const projectErrors = {
  PROJECT_SESSION_ACTIVE: 'sessionActive',
  PROJECT_QUOTA_EXCEEDED: 'quotaExceeded',
  PROJECT_NAME_CONFLICT: 'nameConflict',
  [dirtyCode]: 'dirtyDescription',
} as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function readProjectError(value: unknown) {
  const record = asRecord(value);
  const nested = asRecord(record?.error);
  const details = asRecord(nested?.details) ?? asRecord(record?.details);
  const ipc = extractIpcError(value);
  // Electron may preserve a namespaced code only inside its serialized Error message.
  const serialized = value instanceof Error ? /(?:^|: Error: )\[([A-Z0-9_]+)\]/u.exec(value.message)?.[1] : undefined;
  for (const candidate of [details?.code, nested?.code, record?.code, record?.error, ipc?.code, ipc?.message, serialized]) {
    if (typeof candidate !== 'string') continue;
    const code = candidate.replace(/^PSB_/u, '') as keyof typeof projectErrors;
    if (Object.hasOwn(projectErrors, code)) return { code, details, key: projectErrors[code] };
  }
  return null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readQuota(value: unknown) {
  const quota = asRecord(asRecord(value)?.quota);
  const used = count(quota?.used);
  const limit = count(quota?.limit);
  return used === null || limit === null ? null : { used, limit };
}

function readRows<T>(value: unknown, field: 'projects' | 'templates'): readonly T[] {
  const rows = Array.isArray(value) ? value : asRecord(value)?.[field];
  return Array.isArray(rows) ? rows as T[] : [];
}

interface PickerProps {
  open: boolean;
  disabled?: boolean;
  selectedId?: string | null;
  onSelect: (project: PsbRemoteProject) => void;
  onDeleted?: (id: string) => void;
}

export function PsbRemoteProjectPicker(props: PickerProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return <AccountProjectPicker key={JSON.stringify([owner.dataOwnerId, owner.generation])} {...props} owner={owner} />;
}

function AccountProjectPicker({ open, disabled, selectedId, onSelect, onDeleted, owner }: PickerProps & {
  owner: ReturnType<typeof getDataOwnerGeneration>;
}) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const labelId = useId();
  const [projects, setProjects] = useState<readonly PsbRemoteProject[]>([]);
  const [templates, setTemplates] = useState<readonly PsbRemoteProjectTemplate[]>([]);
  const [available, setAvailable] = useState(false);
  const [quota, setQuota] = useState<ReturnType<typeof readQuota>>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const visible = useRef(false);
  const [creating, setCreating] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [error, setError] = useState('');
  const selectedTemplate = templates.find((template) => templateIdentity(template) === templateId);
  const invalidName = Boolean(name.trim() && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(name.trim()));
  const quotaFull = quota !== null && quota.used >= quota.limit;

  useEffect(() => {
    if (!open) return;
    visible.current = true;
    const bridge = window.electronAPI?.psbRemote;
    let cancelled = false;
    setLoading(true);
    setError('');
    if (!bridge?.listProjects || !bridge.listRemoteProjectTemplates) {
      setError('loadFailed');
      setLoading(false);
      return () => { visible.current = false; };
    }
    void Promise.allSettled([bridge.listProjects(), bridge.listRemoteProjectTemplates()]).then(([items, catalog]) => {
      if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
      const projectResult = items.status === 'fulfilled' ? items.value : null;
      const templateResult = catalog.status === 'fulfilled' ? catalog.value : null;
      const nextTemplates = readRows<PsbRemoteProjectTemplate>(templateResult, 'templates');
      setProjects(readRows<PsbRemoteProject>(projectResult, 'projects'));
      setTemplates(nextTemplates);
      // Older bridges expose bare arrays and preserve quota on the individual template rows.
      setQuota(readQuota(projectResult) ?? readQuota(templateResult) ?? nextTemplates.map(readQuota).find(Boolean) ?? null);
      if (!projectResult || !templateResult) setError('loadFailed');
      setAvailable(true);
      setLoading(false);
    });
    return () => { cancelled = true; visible.current = false; };
  }, [open, owner, refresh]);

  async function mutate(action: (signal: AbortSignal) => Promise<void>, fallback: string) {
    if (mutation.current || disabled || loading || !available || !isDataOwnerGenerationCurrent(owner)) return;
    const controller = new AbortController();
    const unsubscribe = subscribeDataOwnerGeneration(() => {
      if (!isDataOwnerGenerationCurrent(owner)) controller.abort();
    });
    mutation.current = true;
    setBusy(true);
    setError('');
    try { await action(controller.signal); }
    catch (error) { if (isDataOwnerGenerationCurrent(owner)) setError(readProjectError(error)?.key ?? fallback); }
    finally {
      unsubscribe();
      mutation.current = false;
      setBusy(false);
    }
  }

  function closeForm() {
    setCreating(false);
    setTemplateId('');
    setName('');
    setBranch('');
    setError('');
  }

  function create() {
    if (!selectedTemplate || invalidName || quotaFull) return;
    void mutate(async () => {
      const project = await window.electronAPI.psbRemote.createProject({
        templateProjectId: Number(templateId),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
      });
      if (readProjectError(project)) throw project;
      if (!project.id) throw new Error('Invalid project response');
      if (!isDataOwnerGenerationCurrent(owner)) return;
      setProjects((current) => [project, ...current.filter(({ id }) => id !== project.id)]);
      setQuota((current) => current && { ...current, used: current.used + 1 });
      closeForm();
      if (visible.current && isReadyPsbRemoteProject(project)) onSelect(project);
    }, 'createFailed');
  }

  function remove(project: PsbRemoteProject) {
    void mutate(async (signal) => {
      const removeTitle = t(`${copy}.delete`);
      if (!await confirm({
        title: removeTitle, description: t(`${copy}.deleteDescription`, { name: project.name }),
        confirmText: removeTitle, confirmVariant: 'destructive',
      }, signal) || signal.aborted) return;
      const bridge = window.electronAPI.psbRemote;
      let result: unknown;
      try {
        result = await bridge.deleteProject(project.id);
      } catch (failure) {
        if (readProjectError(failure)?.code !== dirtyCode) throw failure;
        result = failure;
      }
      if (signal.aborted) return;
      const error = readProjectError(result);
      if (error?.code === dirtyCode) {
        const files = count(error.details?.uncommittedFileCount);
        const commits = count(error.details?.unpushedCommitCount);
        const unverified = readUnverifiedPsbProjectRepos(error.details?.unverifiedRepos);
        const known = files !== null && commits !== null && (!unverified.length || files > 0 || commits > 0)
          ? t(`${copy}.dirtyCounts`, { files, commits })
          : '';
        const unknown = unverified.length
          ? t(`${copy}.unverifiedDetails`, { repos: unverified.map((path) => path ?? t(`${copy}.mainRepo`)).join(' · ') })
          : '';
        if (!await confirm({
          title: removeTitle,
          description: [known, unknown].filter(Boolean).join('\n') || t(`${copy}.dirtyDescription`),
          confirmText: removeTitle, confirmVariant: 'destructive',
        }, signal) || signal.aborted) return;
        result = await bridge.deleteProject(project.id, true);
      }
      if (readProjectError(result) || asRecord(result)?.ok === false) throw result;
      if (signal.aborted) return;
      setProjects((current) => current.filter(({ id }) => id !== project.id));
      setQuota((current) => current && { ...current, used: Math.max(0, current.used - 1) });
      onDeleted?.(project.id);
    }, 'deleteFailed');
  }

  if (!open) return null;
  const locked = disabled || busy || loading || !available;
  return (
    <section aria-labelledby={labelId} className="min-h-0 min-w-0 space-y-2 overflow-y-auto px-2 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 id={labelId} className="text-12 font-medium text-[var(--text-secondary)]">{t(`${copy}.title`)}</h3>
        <Button size="xs" variant="secondary" tone="quiet" disabled={busy || loading}
          onClick={() => setRefresh((value) => value + 1)}>{t('remoteWorkspace.dialog.refresh')}</Button>
      </div>
      {error && <p role="alert" className="text-12 text-[var(--error-fg)]">{t(`${copy}.${error}`)}</p>}
      {quota && <p className="text-12 tabular-nums text-[var(--text-secondary)]">
        {t(`${copy}.quotaUsage`, quota)}
      </p>}
      {quotaFull && error !== 'quotaExceeded' && (
        <p role="status" className="text-12 text-[var(--text-secondary)]">{t(`${copy}.quotaExceeded`)}</p>
      )}
      {loading && <p role="status" className="text-12 text-[var(--text-secondary)]">{t(`${copy}.loading`)}</p>}
      {!loading && available && !projects.length && !error && (
        <p className="text-12 text-[var(--text-secondary)]">{t(`${copy}.empty`)}</p>
      )}
      {available && projects.map((project) => (
        <div key={project.id} className="flex items-center gap-1 rounded-lg hover:bg-[var(--surface-hover)]">
          <button type="button" className="min-w-0 flex-1 px-2 py-1.5 text-left disabled:opacity-60"
            aria-pressed={project.id === selectedId} disabled={locked || !isReadyPsbRemoteProject(project)}
            onClick={() => onSelect(project)}>
            <span className="block truncate text-13 font-medium">{project.name}</span>
            <span className="block truncate text-12 text-[var(--text-secondary)]">
              {[project.branch, !isReadyPsbRemoteProject(project) && t(`${copy}.notReady`)].filter(Boolean).join(' · ')}
            </span>
          </button>
          <Button variant="secondary" tone="quiet" size="xs" disabled={locked || project.state === 'deleting'}
            aria-label={t(`${copy}.deleteNamed`, { name: project.name })}
            onClick={() => remove(project)}>{t(`${copy}.delete`)}</Button>
        </div>
      ))}
      {creating && available ? (
        <div className="space-y-2">
          <select aria-label={t(`${copy}.template`)} value={templateId} disabled={locked}
            className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-13"
            onChange={(event) => setTemplateId(event.target.value)}>
            <option value="">{t(`${copy}.template`)}</option>
            {templates.map((template) => {
              const id = templateIdentity(template);
              return id ? <option key={id} value={id}>{template.name}</option> : null;
            })}
          </select>
          <Input aria-label={t(`${copy}.name`)} placeholder={t(`${copy}.name`)} value={name} maxLength={63}
            disabled={locked} onChange={setName} />
          <Input aria-label={t(`${copy}.branch`)} placeholder={selectedTemplate?.defaultBranch || t(`${copy}.branch`)}
            value={branch} disabled={locked} onChange={setBranch} />
          {invalidName && (
            <p className="text-12 text-[var(--error-fg)]">{t(`${copy}.invalidName`)}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="secondary" disabled={busy} onClick={closeForm}>{t('logic.confirm.cancel')}</Button>
            <Button size="xs" disabled={locked || !selectedTemplate || invalidName || quotaFull}
              onClick={create}>{t(`${copy}.create`)}</Button>
          </div>
        </div>
      ) : (
        <Button size="xs" variant="secondary" disabled={locked || !templates.length || quotaFull}
          onClick={() => setCreating(true)}>{t(`${copy}.create`)}</Button>
      )}
    </section>
  );
}

function templateIdentity(template: PsbRemoteProjectTemplate): string {
  // PSB sends the numeric project id of the template.
  const id = ('projectId' in template ? template.projectId : template.id);
  return /^(?:[1-9][0-9]*)$/u.test(String(id)) && Number.isSafeInteger(Number(id)) ? String(id) : '';
}

export function isReadyPsbRemoteProject(project: PsbRemoteProject): boolean {
  return project.state === 'ready' && project.clientOnline !== false;
}
