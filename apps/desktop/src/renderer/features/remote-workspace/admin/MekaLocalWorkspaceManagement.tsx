import { useEffect, useState, type ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { MekaRouterInstance } from '../../../../shared/meka-router';
import { readMekaWorkspaceBindings } from '../../../../shared/meka-workspace-bindings';
import { MekaWorkspaceManagementShell } from './MekaWorkspaceManagementShell';
import { MekaLocalWorkspaceVcs } from '../local-vcs/MekaLocalWorkspaceVcs';
import type { MekaLocalWorkspaceManagementTarget } from './mekaWorkspaceManagementTarget';

type MekaLocalManagementTab = 'mekaOverview' | 'versionControl' | 'mekaLocalReview';

interface MekaLocalManagementSlotInput {
  readonly target: MekaLocalWorkspaceManagementTarget;
  readonly visible: boolean;
}

export interface MekaLocalWorkspaceManagementProps extends MekaLocalManagementSlotInput {
  readonly renderMekaActions?: (input: MekaLocalManagementSlotInput) => ReactNode;
  readonly renderMekaVersionControl?: (input: MekaLocalManagementSlotInput) => ReactNode;
  readonly renderMekaLocalReview?: (input: MekaLocalManagementSlotInput) => ReactNode;
}

type MekaBoundInstances = { projectId: string; instances: readonly MekaRouterInstance[] | null };

function useMekaBoundInstances(projectId: string | null, visible: boolean) {
  const [mekaResult, setMekaResult] = useState<MekaBoundInstances | null>(null);
  useEffect(() => {
    if (!visible || !projectId) return;
    const mekaRouter = window.electronAPI?.mekaSettings?.router;
    if (!mekaRouter) return;
    const mekaOwner = getDataOwnerGeneration();
    let mekaCancelled = false;
    const mekaCurrent = () => !mekaCancelled && isDataOwnerGenerationCurrent(mekaOwner);
    void (async () => {
      try {
        const bindings = await readMekaWorkspaceBindings(mekaRouter, projectId, mekaCurrent);
        if (!mekaCurrent()) return;
        const instances = bindings.status === 'unbound' ? []
          : bindings.status === 'bound' && bindings.instances.length ? bindings.instances : null;
        setMekaResult({ projectId, instances });
      } catch {
        if (mekaCurrent()) setMekaResult({ projectId, instances: null });
      }
    })();
    return () => { mekaCancelled = true; };
  }, [projectId, visible]);
  return mekaResult?.projectId === projectId ? mekaResult.instances : null;
}

export function MekaLocalWorkspaceManagement({
  target, visible, renderMekaActions, renderMekaVersionControl, renderMekaLocalReview,
}: MekaLocalWorkspaceManagementProps) {
  const { t } = useTranslation();
  const [mekaTab, setMekaTab] = useState<MekaLocalManagementTab>('mekaOverview');
  const mekaSlotInput = { target, visible };
  const mekaOverviewVisible = visible && mekaTab === 'mekaOverview';
  const mekaInstances = useMekaBoundInstances(target.projectId, mekaOverviewVisible);
  const mekaUnavailable = t('remoteWorkspace.admin.mekaOverview.notProvided');
  const mekaManagementLabel = t('remoteWorkspace.admin.mekaManagementTitle');

  return (
    <MekaWorkspaceManagementShell
      label={mekaManagementLabel}
      header={
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-default)] px-2.5 py-2">
          <Folder size={14} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />
          <h2 className="min-w-0 truncate text-13 font-medium text-[var(--text-primary)]" title={target.directory}>
            {target.directory}
          </h2>
        </div>
      }
      actions={renderMekaActions && (
        <div hidden={!mekaOverviewVisible}>
          {renderMekaActions({ target, visible: mekaOverviewVisible })}
        </div>
      )}
      tabs={[
        { value: 'mekaOverview', label: t('remoteWorkspace.admin.categories.mekaOverview') },
        { value: 'versionControl', label: t('remoteWorkspace.admin.categories.versionControl') },
        { value: 'mekaLocalReview', label: t('remoteWorkspace.admin.categories.mekaLocalReview') },
      ]}
      active={mekaTab}
      onSelect={setMekaTab}
      body={
        mekaTab === 'mekaOverview' ? (
          <dl className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
            <div>
              <dt className="text-11 text-[var(--text-secondary)]">{t('remoteWorkspace.admin.mekaLocalDirectory')}</dt>
              <dd className="mt-0.5 break-all text-13 text-[var(--text-primary)]">{target.directory}</dd>
            </div>
            <div>
              <dt className="text-11 text-[var(--text-secondary)]">{t('remoteWorkspace.admin.mekaBoundInstances')}</dt>
              <dd className="mt-0.5 text-13 text-[var(--text-primary)]">
                {mekaInstances === null
                  ? mekaUnavailable
                  : mekaInstances.length === 0
                    ? t('remoteWorkspace.admin.mekaNoBoundInstances')
                    : (
                        <ul>
                          {mekaInstances.map((instance) => (
                            <li key={instance.id} className="break-words">
                              {instance.projectName ? `${instance.projectName} · ${instance.instanceId}` : instance.instanceId}
                            </li>
                          ))}
                        </ul>
                      )}
              </dd>
            </div>
          </dl>
        ) : (
          (mekaTab === 'versionControl'
            ? (renderMekaVersionControl?.(mekaSlotInput) ?? <MekaLocalWorkspaceVcs {...mekaSlotInput} />)
            : renderMekaLocalReview?.(mekaSlotInput)) ??
          <p className="p-2.5 text-13 text-[var(--text-secondary)]">
            {t('remoteWorkspace.admin.mekaLocalPanelUnavailable')}
          </p>
        )
      }
    />
  );
}
