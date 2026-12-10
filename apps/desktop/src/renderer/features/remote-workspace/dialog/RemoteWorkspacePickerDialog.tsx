import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useTranslation } from 'react-i18next';
import { Check, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { ErrorNotice } from '@/components/ui/error-notice';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

import {
  psbWorkspaceHealth,
  type PsbProjectTemplate,
  type PsbRemoteClient,
  type PsbRemoteStatus,
  type PsbRemoteWorkspace,
} from '../../../../shared/psb-remote-workspace';
import { tryGetPsbRemoteBridge } from '../bridge';
import { psbFailureText } from '../psbFailureText';
import { WorkspaceVcsNoticeView } from '../vcs/WorkspaceVcsNoticeView';
import { psbFailureDiagnosticText, readPsbFailure, type PsbFailureInfo } from './psbFailure';
import { PsbWorkspaceRow } from './PsbWorkspaceRow';
import { usePsbOccupyConfirmation } from './PsbOccupyNoteConfirm';
import type { RemoteWorkspacePickerCreated } from './psbSessionIdentity';
import { psbWorkspaceNote, psbWorkspaceRowDisplayName } from './psbWorkspaceDisplay';
import { usePsbWorkspaceListKeyboard } from './usePsbWorkspaceListKeyboard';
import { usePsbWorkspaceSelection } from './usePsbWorkspaceSelection';

export type { RemoteWorkspacePickerCreated };

export type RemoteWorkspacePickerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & (
  | {
      mekaReadOnly: true;
      onMekaBrowseCloseAutoFocus?: (event: Event) => void;
      onCreated?: never;
      initialTab?: never;
    }
  | {
      mekaReadOnly?: false;
      onMekaBrowseCloseAutoFocus?: never;
      onCreated: (result: RemoteWorkspacePickerCreated) => void;
      initialTab?: 'existing' | 'create';
    }
);

type DialogTab = 'existing' | 'create';

const CREATE_WORKSPACE_TAB_ENABLED = false;

const SECTION_LABEL_CLASS = 'mb-1.5 block text-12 font-medium text-[var(--text-secondary)]';
const PICK_ROW_CLASS = cn(
  'flex w-full items-center gap-2.5 rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-left transition-colors outline-none',
  'focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
  'disabled:cursor-not-allowed disabled:opacity-60',
  'enabled:hover:bg-[var(--surface-hover)]',
);
const PICK_ROW_SELECTED_CLASS = 'border-[var(--accent-emphasis)] bg-[var(--surface-hover)]';

export function RemoteWorkspacePickerDialog({
  open,
  onOpenChange,
  onCreated,
  initialTab = 'existing',
  mekaReadOnly = false,
  onMekaBrowseCloseAutoFocus,
}: RemoteWorkspacePickerDialogProps) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const confirmOccupyWithNote = usePsbOccupyConfirmation();
  const [tab, setTab] = useState<DialogTab>(
    CREATE_WORKSPACE_TAB_ENABLED && !mekaReadOnly ? initialTab : 'existing',
  );
  const [status, setStatus] = useState<PsbRemoteStatus | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [clients, setClients] = useState<readonly PsbRemoteClient[]>([]);
  const [templates, setTemplates] = useState<readonly PsbProjectTemplate[]>([]);
  const [createDataLoading, setCreateDataLoading] = useState(false);
  const [createDataLoaded, setCreateDataLoaded] = useState(false);
  const [createDataError, setCreateDataError] = useState<PsbFailureInfo | null>(null);
  const [clientId, setClientId] = useState('');
  const [templateKey, setTemplateKey] = useState('');
  const [title, setTitle] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [createdSelectTarget, setCreatedSelectTarget] = useState<PsbRemoteWorkspace | null>(null);

  const aliveRef = useRef(true);
  const createDataRequestRef = useRef(false);
  const creatingWorkspaceRef = useRef(false);

  const selection = usePsbWorkspaceSelection({
    open,
    disabled: creatingWorkspace || mekaReadOnly,
  });
  const busy = selection.busy || creatingWorkspace;
  const [mekaOccupancyNow, setMekaOccupancyNow] = useState(Date.now);
  const mekaOccupancyClockRunning =
    open &&
    tab === 'existing' &&
    selection.workspaces.some(
      ({ occupancy }) => occupancy.occupied && (occupancy.occupiedAt ?? 0) > 0,
    );

  useEffect(() => {
    if (!mekaOccupancyClockRunning) return;
    setMekaOccupancyNow(Date.now());
    const mekaOccupancyTimer = window.setInterval(() => setMekaOccupancyNow(Date.now()), 1_000);
    return () => window.clearInterval(mekaOccupancyTimer);
  }, [mekaOccupancyClockRunning]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(async () => {
    const bridge = tryGetPsbRemoteBridge();
    if (!bridge) return;
    try {
      const next = await bridge.status();
      if (aliveRef.current) setStatus(next);
    } catch (error) {
      if (aliveRef.current) {
        setStatus(null);
        setCreateDataError((previous) => previous ?? readPsbFailure(error));
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(CREATE_WORKSPACE_TAB_ENABLED && !mekaReadOnly ? initialTab : 'existing');
    setSelectedWorkspaceId(null);
    setCreateDataError(null);
    setCreateDataLoaded(false);
    setClients([]);
    setTemplates([]);
    setClientId('');
    setTemplateKey('');
    setTitle('');
    setCreatedSelectTarget(null);
    void loadStatus();
  }, [initialTab, loadStatus, mekaReadOnly, open]);

  useEffect(() => {
    if (
      !open ||
      mekaReadOnly ||
      tab !== 'create' ||
      createDataLoaded ||
      createDataRequestRef.current
    )
      return;
    const bridge = tryGetPsbRemoteBridge();
    if (!bridge) {
      setCreateDataError(readPsbFailure(null));
      return;
    }
    createDataRequestRef.current = true;
    setCreateDataLoading(true);
    setCreateDataError(null);
    void (async () => {
      try {
        const [clientResult, templateResult] = await Promise.all([
          bridge.listClients(),
          bridge.listProjectTemplates(),
        ]);
        if (!aliveRef.current) return;
        setClients(clientResult.clients);
        setTemplates(templateResult.templates);
        setCreateDataLoaded(true);
      } catch (error) {
        if (aliveRef.current) setCreateDataError(readPsbFailure(error));
      } finally {
        createDataRequestRef.current = false;
        if (aliveRef.current) setCreateDataLoading(false);
      }
    })();
  }, [createDataLoaded, mekaReadOnly, open, tab]);

  const selectedIndex = useMemo(
    () => selection.workspaces.findIndex((workspace) => workspace.id === selectedWorkspaceId),
    [selectedWorkspaceId, selection.workspaces],
  );
  const selectedWorkspace =
    selectedIndex >= 0 ? (selection.workspaces[selectedIndex] ?? null) : null;
  const canSelect =
    !!selectedWorkspace &&
    selection.heldWorkspaceId === selectedWorkspace.id &&
    psbWorkspaceHealth(selectedWorkspace).canStartSession;

  const keyboard = usePsbWorkspaceListKeyboard({
    role: 'listbox',
    ariaLabel: t('remoteWorkspace.dialog.tabExisting'),
    itemCount: mekaReadOnly ? 0 : selection.workspaces.length,
    isEnabled: (index) => {
      const workspace = selection.workspaces[index];
      return !mekaReadOnly && !!workspace && psbWorkspaceHealth(workspace).canStartSession;
    },
    selectedIndex,
    onMoveFocus: () => undefined,
  });

  const beginWorkspaceSelection = useCallback(
    async (workspace: PsbRemoteWorkspace) => {
      if (mekaReadOnly || busy || selection.pendingOccupy) return;
      const outcome = selection.requestSelect(workspace);
      if (outcome.kind === 'blocked') return;
      if (outcome.releasedWorkspaceId) setSelectedWorkspaceId(null);
      if (outcome.kind === 'selected') {
        setSelectedWorkspaceId(outcome.created.workspaceId);
        return;
      }
      const name =
        selection.labels.get(workspace.id)?.name ?? psbWorkspaceRowDisplayName(workspace);
      const confirmation = await confirmOccupyWithNote({
        confirm,
        workspaceName: name,
        initialNote: psbWorkspaceNote(workspace),
      });
      if (!confirmation.confirmed) {
        selection.cancelOccupy();
        return;
      }
      const created = await selection.confirmOccupy(confirmation.note);
      if (!created) return;
      setSelectedWorkspaceId(created.workspaceId);
    },
    [busy, confirm, confirmOccupyWithNote, mekaReadOnly, selection, t],
  );

  const close = useCallback(
    (next: boolean) => {
      if (!next && !mekaReadOnly) selection.cancel();
      onOpenChange(next);
    },
    [mekaReadOnly, onOpenChange, selection],
  );

  const handleSelectWorkspace = useCallback(() => {
    if (!onCreated || busy) return;
    const created = selection.handoffSelection();
    if (!created) return;
    onCreated(created);
    close(false);
  }, [busy, close, onCreated, selection]);

  const canCreateWorkspace = !!clientId && !!templateKey;

  const handleCreateWorkspace = useCallback(async () => {
    const bridge = tryGetPsbRemoteBridge();
    if (mekaReadOnly || !bridge || !clientId || !templateKey) return;
    if (creatingWorkspaceRef.current || selection.busy) return;
    creatingWorkspaceRef.current = true;
    setCreatingWorkspace(true);
    setCreateDataError(null);
    try {
      const created = await bridge.createWorkspace({
        clientId,
        templateKey,
        ...(title.trim() ? { title: title.trim() } : {}),
      });
      const next = await selection.refresh();
      if (!aliveRef.current) return;
      const list = next ?? [];
      if (!list.some((workspace) => workspace.id === created.workspace.id)) {
        selection.adoptWorkspace?.(created.workspace);
      }
      setSelectedWorkspaceId(created.workspace.id);
      setTab('existing');
      if (psbWorkspaceHealth(created.workspace).canStartSession) {
        setCreatedSelectTarget(created.workspace);
      }
    } catch (error) {
      if (aliveRef.current) setCreateDataError(readPsbFailure(error));
    } finally {
      creatingWorkspaceRef.current = false;
      if (aliveRef.current) setCreatingWorkspace(false);
    }
  }, [clientId, mekaReadOnly, selection, templateKey, title]);

  useEffect(() => {
    if (!open || creatingWorkspace || !createdSelectTarget) return;
    const workspace = createdSelectTarget;
    setCreatedSelectTarget(null);
    void beginWorkspaceSelection(workspace);
  }, [beginWorkspaceSelection, createdSelectTarget, creatingWorkspace, open]);

  const statusReason = status && !status.ready ? status.reasonKey : null;
  const MekaWorkspaceList = mekaReadOnly ? 'ul' : 'div';

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        close(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          data-testid="remote-workspace-picker-dialog"
          className="modal-panel fixed left-1/2 top-1/2 z-modal flex max-h-[min(620px,85vh)] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col p-4 focus:outline-none"
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={onMekaBrowseCloseAutoFocus}
        >
          <Dialog.Title className="shrink-0 text-18 font-medium text-[var(--confirm-title)]">
            {t(
              mekaReadOnly
                ? 'remoteWorkspace.dialog.mekaWorkspaceList'
                : 'remoteWorkspace.dialog.title',
            )}
          </Dialog.Title>
          <Dialog.Description className="mt-1 shrink-0 text-13 leading-[1.5] text-[var(--confirm-desc)]">
            {t(
              mekaReadOnly
                ? 'remoteWorkspace.dialog.mekaWorkspaceListDescription'
                : 'remoteWorkspace.dialog.subtitle',
            )}
          </Dialog.Description>
          {status?.ready && status.host ? (
            <p className="mt-1 shrink-0 text-11 text-[var(--text-tertiary)]">{status.host}</p>
          ) : null}

          {CREATE_WORKSPACE_TAB_ENABLED && !mekaReadOnly ? (
            <div className="mt-3 shrink-0">
              <SegmentedControl<DialogTab>
                aria-label={t('remoteWorkspace.dialog.title')}
                role="tablist"
                value={tab}
                disabled={busy}
                fullWidth
                options={[
                  { value: 'existing', label: t('remoteWorkspace.dialog.tabExisting') },
                  { value: 'create', label: t('remoteWorkspace.dialog.tabCreate') },
                ]}
                onValueChange={(next) => {
                  if (busy) return;
                  setTab(next);
                  selection.dismissError();
                }}
              />
            </div>
          ) : null}

          {statusReason ? (
            <div className="mt-3 shrink-0">
              <ErrorNotice message={t(statusReason)} />
            </div>
          ) : null}

          {mekaReadOnly || tab === 'existing' ? (
            <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
              {!mekaReadOnly ? (
                <span className={cn(SECTION_LABEL_CLASS, 'mb-0')}>
                  {t('remoteWorkspace.dialog.tabExisting')}
                </span>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="secondary"
                compact
                className={mekaReadOnly ? 'ml-auto' : undefined}
                disabled={selection.listLoading || busy}
                onClick={() => void selection.refresh()}
              >
                <span
                  className={selection.listLoading ? 'inline-flex animate-spin motion-reduce:animate-none' : 'inline-flex'}
                  aria-hidden="true"
                >
                  <RefreshCw size={12} />
                </span>
                {t('remoteWorkspace.dialog.refresh')}
              </Button>
            </div>
          ) : null}

          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5',
              mekaReadOnly || tab === 'existing' ? 'mt-1.5' : 'mt-3',
            )}
          >
            {mekaReadOnly || tab === 'existing' ? (
              <div className="flex flex-col gap-1.5">
                {selection.listError ? (
                  <ErrorNotice
                    message={psbFailureText(t, selection.listError)}
                    description={psbFailureDiagnosticText(selection.listError) ?? undefined}
                    actions={
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        compact
                        disabled={selection.listLoading || busy}
                        onClick={() => void selection.refresh()}
                      >
                        {t('remoteWorkspace.dialog.refresh')}
                      </Button>
                    }
                  />
                ) : null}
                {selection.listLoading && selection.workspaces.length === 0 ? (
                  <div className="flex items-center gap-2 px-1 py-6 text-13 text-[var(--text-secondary)]">
                    <Spinner size={14} />
                    {t('remoteWorkspace.dialog.workspaceListLoading')}
                  </div>
                ) : null}
                {!selection.listLoading &&
                !selection.listError &&
                selection.workspaces.length === 0 ? (
                  <p className="px-1 py-6 text-13 text-[var(--text-secondary)]">
                    {t('remoteWorkspace.dialog.workspaceListEmpty')}
                  </p>
                ) : null}
                <MekaWorkspaceList
                  className="flex flex-col gap-1.5 [container-type:inline-size]"
                  data-testid="psb-workspace-list"
                  {...(mekaReadOnly
                    ? { 'aria-label': t('remoteWorkspace.dialog.mekaWorkspaceList') }
                    : keyboard.containerProps)}
                >
                  {selection.workspaces.map((workspace, index) => {
                    const health = psbWorkspaceHealth(workspace);
                    const selected = workspace.id === selectedWorkspaceId;
                    return (
                      <PsbWorkspaceRow
                        key={workspace.id}
                        workspace={workspace}
                        health={health}
                        mekaOccupancyNow={mekaOccupancyNow}
                        mekaReadOnly={mekaReadOnly}
                        labels={
                          selection.labels.get(workspace.id) ?? {
                            name: workspace.title || workspace.id,
                            secondary: null,
                          }
                        }
                        selected={selected}
                        occupying={selection.occupyingId === workspace.id}
                        busy={busy}
                        testId={`psb-workspace-row-${workspace.id}`}
                        keyboardProps={keyboard.getItemProps(index)}
                        onActivate={() => {
                          keyboard.noteActivated(index);
                          void beginWorkspaceSelection(workspace);
                        }}
                      />
                    );
                  })}
                </MekaWorkspaceList>
              </div>
            ) : (
              <div className="flex flex-col gap-3" data-testid="psb-workspace-create-form">
                {createDataError ? (
                  <ErrorNotice
                    message={psbFailureText(t, createDataError)}
                    description={psbFailureDiagnosticText(createDataError) ?? undefined}
                  />
                ) : null}
                <div>
                  <span className={SECTION_LABEL_CLASS}>{t('remoteWorkspace.dialog.client')}</span>
                  {createDataLoading && clients.length === 0 ? (
                    <div className="flex items-center gap-2 px-1 py-3 text-13 text-[var(--text-secondary)]">
                      <Spinner size={14} />
                      {t('remoteWorkspace.dialog.workspaceListLoading')}
                    </div>
                  ) : clients.length === 0 ? (
                    <p className="px-1 py-2 text-12 text-[var(--text-secondary)]">
                      {t('remoteWorkspace.dialog.clientPlaceholder')}
                    </p>
                  ) : (
                    <div
                      className="flex max-h-[168px] flex-col gap-1 overflow-y-auto"
                      role="radiogroup"
                      aria-label={t('remoteWorkspace.dialog.client')}
                    >
                      {clients.map((client) => {
                        const selected = client.id === clientId;
                        const unavailable = !client.online;
                        return (
                          <button
                            key={client.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-testid={`psb-client-row-${client.id}`}
                            disabled={unavailable || busy}
                            onClick={() => {
                              setClientId(client.id);
                              selection.dismissError();
                            }}
                            className={cn(
                              PICK_ROW_CLASS,
                              'items-center',
                              selected && PICK_ROW_SELECTED_CLASS,
                            )}
                          >
                            <span className="flex size-4 shrink-0 items-center justify-center">
                              {selected ? (
                                <Check size={14} className="text-[var(--accent-emphasis)]" />
                              ) : null}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-13 text-[var(--text-primary)]">
                              {client.name || client.id}
                            </span>
                            {unavailable ? (
                              <span className="shrink-0 text-11 text-[var(--text-tertiary)]">
                                {t('remoteWorkspace.error.clientOffline')}
                              </span>
                            ) : client.agents.some((agent) => agent.available) ? null : (
                              <span className="shrink-0 text-11 text-[var(--warning-fg)]">
                                {t('remoteWorkspace.badge.agentUnsupported')}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div>
                  <span className={SECTION_LABEL_CLASS}>
                    {t('remoteWorkspace.dialog.template')}
                  </span>
                  {createDataLoading && templates.length === 0 ? (
                    <div className="flex items-center gap-2 px-1 py-3 text-13 text-[var(--text-secondary)]">
                      <Spinner size={14} />
                      {t('remoteWorkspace.dialog.workspaceListLoading')}
                    </div>
                  ) : templates.length === 0 ? (
                    <p className="px-1 py-2 text-12 text-[var(--text-secondary)]">
                      {t('remoteWorkspace.dialog.templatePlaceholder')}
                    </p>
                  ) : (
                    <div
                      className="flex max-h-[168px] flex-col gap-1 overflow-y-auto"
                      role="radiogroup"
                      aria-label={t('remoteWorkspace.dialog.template')}
                    >
                      {templates.map((template) => {
                        const selected = template.key === templateKey;
                        return (
                          <button
                            key={template.key}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-testid={`psb-template-row-${template.key}`}
                            disabled={busy}
                            onClick={() => {
                              setTemplateKey(template.key);
                              selection.dismissError();
                            }}
                            className={cn(
                              PICK_ROW_CLASS,
                              'items-center',
                              selected && PICK_ROW_SELECTED_CLASS,
                            )}
                          >
                            <span className="flex size-4 shrink-0 items-center justify-center">
                              {selected ? (
                                <Check size={14} className="text-[var(--accent-emphasis)]" />
                              ) : null}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-13 text-[var(--text-primary)]">
                                {template.title}
                              </span>
                              {template.description ? (
                                <span className="block truncate text-11 text-[var(--text-tertiary)]">
                                  {template.description}
                                </span>
                              ) : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <label className="block">
                  <span className={SECTION_LABEL_CLASS}>
                    {t('remoteWorkspace.dialog.titleLabel')}
                  </span>
                  <Input
                    value={title}
                    onChange={setTitle}
                    disabled={busy}
                    placeholder={t('remoteWorkspace.dialog.titlePlaceholder')}
                  />
                </label>
              </div>
            )}
          </div>

          {!mekaReadOnly && selection.vcsNotice ? (
            <div className="mt-3 shrink-0" data-testid="psb-workspace-vcs-notice-slot">
              <WorkspaceVcsNoticeView
                workspaceId={selection.vcsNotice.workspaceId}
                notice={selection.vcsNotice.notice}
                variant="inline"
              />
            </div>
          ) : null}

          {!mekaReadOnly && selection.visibleActionError ? (
            <div className="mt-3 shrink-0">
              <ErrorNotice
                message={psbFailureText(t, selection.visibleActionError)}
                description={psbFailureDiagnosticText(selection.visibleActionError) ?? undefined}
              />
            </div>
          ) : null}

          <div className="mt-4 flex shrink-0 justify-end gap-2.5">
            <Button type="button" size="lg" variant="secondary" onClick={() => close(false)}>
              {t(
                mekaReadOnly
                  ? 'remoteWorkspace.dialog.mekaWorkspaceListClose'
                  : 'remoteWorkspace.dialog.cancel',
              )}
            </Button>
            {mekaReadOnly ? null : tab === 'existing' ? (
              <Button
                type="button"
                size="lg"
                variant="primary"
                data-testid="psb-start-session"
                loading={selection.busy}
                allowWhileLoading
                aria-disabled={busy || !canSelect}
                disabled={!busy && !canSelect}
                onClick={() => void handleSelectWorkspace()}
              >
                {selection.busy
                  ? t('remoteWorkspace.dialog.working')
                  : t('remoteWorkspace.dialog.select')}
              </Button>
            ) : (
              <Button
                type="button"
                size="lg"
                variant="primary"
                data-testid="psb-create-workspace"
                loading={creatingWorkspace}
                allowWhileLoading
                aria-disabled={busy || !canCreateWorkspace}
                disabled={!creatingWorkspace && !canCreateWorkspace}
                onClick={() => void handleCreateWorkspace()}
              >
                {creatingWorkspace
                  ? t('remoteWorkspace.dialog.creatingWorkspace')
                  : t('remoteWorkspace.dialog.createWorkspace')}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
