import { useEffect, useId, useState } from 'react';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useMekaP4Settings } from '@/hooks/useMekaP4Settings';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { mekaAssistantSettings } from './MekaAssistantSettingsSection.settings-search';

const cardClass = 'flex min-w-0 flex-col gap-3 rounded-[12px] border border-[var(--settings-theme-card-border)] bg-[var(--settings-theme-card-bg)]';
const descriptionClass = 'mt-1 text-13 text-[var(--settings-section-desc)]';

function DirectoryPath({ value, placeholder }: { value?: string | null; placeholder: string }) {
  return <div className={cn(
    'flex h-9 min-w-0 flex-[1_1_12rem] items-center rounded-md border px-3 text-14',
    'border-[var(--settings-input-border)] bg-[var(--settings-input-bg)]',
    value ? 'text-[var(--settings-input-text)]' : 'text-[var(--text-secondary)]',
  )} title={value ?? undefined}>
    <span className="truncate">{value ?? placeholder}</span>
  </div>;
}

export function MekaWorkspacePathsSection({ appearance = 'settings' }: { appearance?: 'settings' | 'plugin' }) {
  const { t } = useTranslation();
  const { settings, loadError, refresh, setP4Root, setLocalServerPath } = useMekaP4Settings();
  const [pending, setPending] = useState<'choose' | 'clear' | 'refresh'>();
  const p4Title = useId();
  const serverTitle = useId();
  const inSettings = appearance === 'settings';
  const readOnly = settings?.readOnlyBecauseFutureSchema;
  const loading = !settings && loadError === undefined;
  const sectionClass = cn(cardClass, inSettings ? 'p-4' : 'px-4 py-3.5');
  const titleClass = cn('font-medium text-[var(--settings-section-title)]', inSettings ? 'text-16' : 'text-14');

  useEffect(() => {
    if (loadError !== undefined) toast.error(extractIpcError(loadError)?.message ?? t('settings.meka.p4.loadFailed'));
  }, [loadError, t]);

  async function run(operation: NonNullable<typeof pending>, action: () => Promise<void>, errorKey: string) {
    setPending(operation);
    try {
      await action();
    } catch (error) {
      toast.error(extractIpcError(error)?.message ?? t(errorKey));
    } finally {
      setPending(undefined);
    }
  }

  async function pickDirectory(kind: 'p4' | 'localServer') {
    const directory = kind === 'p4' ? settings?.p4RootPath : settings?.localServerPath;
    await run('choose', async () => {
      const selected = await window.electronAPI.dialog.showOpenDirectory(directory ? { defaultPath: directory } : {});
      if (!selected.success || !selected.path) return;
      if (kind === 'p4') {
        await setP4Root(selected.path);
        toast.success(t('settings.meka.p4.saved'));
      } else {
        await setLocalServerPath(selected.path);
        toast.success(t('settings.meka.localServer.saved'));
      }
    }, kind === 'p4' ? 'settings.meka.p4.saveFailed' : 'settings.meka.localServer.saveFailed');
  }

  function clearServer() {
    void run('clear', async () => {
      await setLocalServerPath(null);
      toast.success(t('settings.meka.localServer.cleared'));
    }, 'settings.meka.localServer.saveFailed');
  }

  return <>
    <section id={inSettings ? mekaAssistantSettings.p4.targetId : undefined} aria-labelledby={p4Title} className={sectionClass}>
      <div>
        <h3 id={p4Title} className={titleClass}>{t('settings.meka.p4.title')}</h3>
        <p className={descriptionClass}>{t('settings.meka.p4.description')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DirectoryPath value={settings?.p4RootPath} placeholder={t('settings.meka.p4.placeholder')} />
        <Button type="button" variant="secondary" size="sm" disabled={loading || Boolean(pending) || readOnly}
          data-settings-search-action="Choose the SAGA2 P4 directory"
          onClick={() => void pickDirectory('p4')}>
          <FolderOpen size={16} aria-hidden />{t('settings.meka.p4.browse')}
        </Button>
        <Button type="button" variant="secondary" size="sm" disabled={loading || Boolean(pending)} loading={pending === 'refresh'}
          data-settings-search-action="Reload the saved SAGA2 workspace paths"
          aria-label={t('settings.meka.p4.refresh')}
          onClick={() => void run('refresh', async () => { await refresh(); }, 'settings.meka.p4.loadFailed')}>
          <RefreshCw size={16} aria-hidden />
        </Button>
      </div>
      {readOnly && <p className="text-13 text-[var(--error-fg)]">{t('settings.meka.p4.futureSchemaReadOnly')}</p>}
      <div className="space-y-2">
        <p className="text-13 font-medium text-[var(--text-secondary)]">{t('settings.meka.p4.matchedTitle')}</p>
        {settings?.subfolders.length ? <ul className="flex flex-wrap gap-2">
          {settings.subfolders.map(({ name }) => (
            <li key={name} className="rounded-full bg-[var(--surface-chip)] px-2.5 py-1 text-12 text-[var(--text-primary)]"
              title={t(`settings.meka.p4.subfolders.${name.replace('saga2_', '')}`)}>{name}</li>
          ))}
        </ul> : settings && <p className="text-13 text-[var(--text-secondary)]">{t('settings.meka.p4.noMatches')}</p>}
      </div>
    </section>
    <section id={inSettings ? mekaAssistantSettings.localServer.targetId : undefined} aria-labelledby={serverTitle} className={sectionClass}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={serverTitle} className={titleClass}>{t('settings.meka.localServer.title')}</h3>
          <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-12 text-[var(--text-secondary)]">
            {t('settings.meka.localServer.optionalBadge')}
          </span>
        </div>
        <p className={descriptionClass}>{t('settings.meka.localServer.description')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DirectoryPath value={settings?.localServerPath} placeholder={t('settings.meka.localServer.placeholder')} />
        <Button type="button" variant="secondary" size="sm" disabled={loading || Boolean(pending) || readOnly}
          data-settings-search-action="Choose the local SAGA2 server directory"
          onClick={() => void pickDirectory('localServer')}>
          <FolderOpen size={16} aria-hidden />{t('settings.meka.p4.browse')}
        </Button>
        {settings?.localServerPath && <Button type="button" variant="secondary" tone="quiet" size="sm" disabled={Boolean(pending) || readOnly}
          data-settings-search-action="Clear the saved local SAGA2 server directory"
          onClick={clearServer}>{t('settings.meka.localServer.clear')}</Button>}
      </div>
    </section>
  </>;
}
