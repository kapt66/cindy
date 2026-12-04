import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SegmentedControl } from '@/components/ui/segmented-control';
import type { MekaVcsBranchEvent } from '../../../../shared/meka-workspace-vcs';
import { useMekaVcsBranchExecution } from './MekaVcsBranchExecution';

export type MekaRevisionEntry = { id: string; title?: string; author?: string; date?: string };
export type MekaGitCheckout = { kind: 'named'; name: string } | { kind: 'detached' | 'unknown' };
export type MekaRevisionSummary = {
  repositoryKind: 'git' | 'p4'; status: 'current' | 'mixed' | 'unknown'; entry?: MekaRevisionEntry;
  checkout?: MekaGitCheckout;
};
export type MekaRevisionHistory = { entries: readonly MekaRevisionEntry[]; next?: string; partial?: boolean };
export type MekaGitBranchChoice = {
  name: string; revision: string; ref: string; kind?: 'local' | 'remote';
};
export type MekaGitBranches = {
  current: string; checkout: MekaGitCheckout; branches: readonly MekaGitBranchChoice[]; partial?: boolean; canSwitch: boolean;
};
export type MekaVcsRevisionRead<Result> = { kind: 'ready'; value: Result } |
  { kind: 'unavailable' | 'failed' | 'unsupported' | 'timeout'; reason?: string };
export type MekaBranchTransition = {
  expectedHead: string; expectedBranch: string | null; targetRef: string; targetOid: string;
};
export type MekaBranchReceipt =
  | { kind: 'accepted'; operationId: string }
  | { kind: 'rejected' | 'stale' | 'unknown' };

type MekaBranchObservation = { kind: 'unknown' } | {
  kind: 'receipt'; status: 'pending' | 'succeeded' | 'rejected' | 'unknown';
  events: readonly MekaVcsBranchEvent[]; after: number; canCancel: boolean; cancelRequested: boolean;
};

export interface MekaVcsRevisionOperations {
  readonly summary: (repositoryId: string) => Promise<MekaVcsRevisionRead<MekaRevisionSummary>>;
  readonly history?: (repositoryId: string, cursor?: string) => Promise<MekaVcsRevisionRead<MekaRevisionHistory>>;
  readonly branches?: (repositoryId: string) => Promise<MekaVcsRevisionRead<MekaGitBranches>>;
  readonly switchBranch?: (repositoryId: string, change: MekaBranchTransition) => Promise<MekaBranchReceipt>;
  readonly receipt?: (repositoryId: string, operationId: string, after: number) => Promise<MekaBranchObservation>;
  readonly cancelBranch?: (repositoryId: string, operationId: string) => Promise<boolean>;
}

const MEKA_HISTORY_DISPLAY_LIMIT = 200;

interface MekaVcsRevisionOptions {
  readonly scope: string;
  readonly executionScope: string;
  readonly repositoryId?: string;
  readonly repositoryLabel?: string;
  readonly repositoryKind?: 'git' | 'p4';
  readonly enabled: boolean;
  readonly canRead: boolean;
  readonly canSwitch: boolean;
  readonly branchAuthorized: boolean;
  readonly isCurrent: () => boolean;
  readonly ownerCurrent: () => boolean;
  readonly operations?: MekaVcsRevisionOperations;
  readonly confirm?: ReturnType<typeof useConfirmDialog>['confirm'];
  readonly acquireWrite: () => (() => void) | undefined;
  readonly blockWrite: (repositoryId: string) => void;
  readonly afterWrite: (repositoryId: string) => void;
}

function mekaSameCheckout(left: MekaGitCheckout | undefined, right: MekaGitCheckout): boolean {
  return left?.kind === right.kind && (left.kind !== 'named' || (right.kind === 'named' && left.name === right.name));
}

function MekaRevisionFields({ entry, p4 }: { entry: MekaRevisionEntry; p4: boolean }) {
  const { i18n } = useTranslation();
  const time = entry.date ? Date.parse(entry.date) : NaN;
  const date = Number.isFinite(time) ? new Intl.DateTimeFormat(i18n?.language, {
    dateStyle: 'medium', timeStyle: 'short',
  }).format(time) : undefined;
  return <>
    <code title={entry.id} className="shrink-0 text-12 text-[var(--text-secondary)]">{p4 ? entry.id : entry.id.slice(0, 12)}</code>
    {entry.title && <span title={entry.title} className="min-w-0 truncate">{entry.title}</span>}
    {(entry.author || date) && <span className="ms-auto min-w-0 truncate text-12 text-[var(--text-secondary)]"
      title={[entry.author, date].filter(Boolean).join(' · ')}>
      {entry.author}{entry.author && date ? ' · ' : ''}{date && <time dateTime={entry.date}>{date}</time>}
    </span>}
  </>;
}

export function useMekaVcsRevision(options: MekaVcsRevisionOptions): {
  readonly header: ReactNode; readonly history: ReactNode; readonly showingHistory: boolean;
  readonly readBusy: boolean; readonly changesPanelId?: string; readonly branchDialog: ReactNode;
  readonly branchRunning: boolean;
} {
  const { t } = useTranslation();
  const panelId = useId();
  const [page, setPage] = useState<'changes' | 'history'>('changes');
  const [summary, setSummary] = useState<{ key: string; value: MekaVcsRevisionRead<MekaRevisionSummary> }>();
  const [history, setHistory] = useState<{ key: string; value: MekaVcsRevisionRead<MekaRevisionHistory> }>();
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyTailStatus, setHistoryTailStatus] = useState<MekaVcsRevisionRead<never>>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [branches, setBranches] = useState<MekaVcsRevisionRead<MekaGitBranches>>();
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [branchBusy, setBranchBusy] = useState(false);
  const [branchQueryBusy, setBranchQueryBusy] = useState(false);
  const { scope, repositoryId, repositoryKind, operations, enabled, canRead } = options;
  const key = JSON.stringify([scope, repositoryId]);
  const latest = useRef({ ...options, key, page, epoch: 0 });
  const epoch = latest.current.epoch + Number(latest.current.key !== key || latest.current.enabled !== enabled);
  latest.current = { ...options, key, page, epoch };
  const branchAbort = useRef<AbortController | undefined>(undefined);
  const historyRequest = useRef<{ key: string; epoch: number } | undefined>(undefined);
  const menuVisible = useRef(false);
  const branchTrigger = useRef<HTMLButtonElement>(null);
  const execution = useMekaVcsBranchExecution({
    ...options, scope: options.executionScope, authorized: options.branchAuthorized, canStartWrite: options.canSwitch,
    restoreFocusTarget: () => branchTrigger.current,
  });
  const summaryCurrent = summary?.key === key ? summary.value : undefined;
  const current = summaryCurrent?.kind === 'ready' ? summaryCurrent.value : undefined;
  const currentHistory = history?.key === key ? history.value : undefined;
  const showingHistory = page === 'history' && !!operations?.history;

  const active = useCallback((requestKey: string, generation: number) => latest.current.key === requestKey &&
    latest.current.epoch === generation && latest.current.enabled && latest.current.isCurrent(), []);

  useEffect(() => {
    setMenuOpen(false);
    setBranches(undefined);
    setHistoryBusy(false);
    setHistoryTailStatus(undefined);
    setSummaryBusy(false);
    setBranchQueryBusy(false);
    menuVisible.current = false;
    return () => branchAbort.current?.abort();
  }, [key, enabled]);

  useEffect(() => {
    if (!options.branchAuthorized) branchAbort.current?.abort();
  }, [options.branchAuthorized]);

  useEffect(() => {
    if (!enabled || !canRead || !repositoryId || !operations || summaryCurrent) return;
    let live = true;
    setSummaryBusy(true);
    void operations.summary(repositoryId).catch((): MekaVcsRevisionRead<MekaRevisionSummary> => ({ kind: 'failed' }))
      .then((value) => {
        if (live && active(key, epoch)) {
          setSummary({ key, value });
          setSummaryBusy(false);
        }
      });
    return () => { live = false; };
  }, [enabled, canRead, repositoryId, operations, key, epoch, summaryCurrent, active]);

  const readHistory = useCallback(async (cursor?: string) => {
    if (!active(key, epoch) || latest.current.page !== 'history' || !repositoryId || !operations?.history ||
      (historyRequest.current?.key === key && historyRequest.current.epoch === epoch) ||
      (cursor && currentHistory?.kind !== 'ready')) return;
    const request = { key, epoch };
    historyRequest.current = request;
    setHistoryBusy(true);
    try {
      const value = await operations.history(repositoryId, cursor)
        .catch((): MekaVcsRevisionRead<MekaRevisionHistory> => ({ kind: 'failed' }));
      if (!active(key, epoch) || latest.current.page !== 'history') return;
      if (cursor && currentHistory?.kind === 'ready') {
        if (value.kind !== 'ready') { setHistoryTailStatus(value); return; }
        const known = new Set(currentHistory.value.entries.map(({ id }) => id));
        const combined = currentHistory.value.entries.concat(value.value.entries.filter(({ id }) => !known.has(id)));
        const next = combined.length < MEKA_HISTORY_DISPLAY_LIMIT && value.value.next !== cursor ? value.value.next : undefined;
        setHistory({ key, value: { kind: 'ready', value: { entries: combined.slice(0, MEKA_HISTORY_DISPLAY_LIMIT),
          next, partial: value.value.partial || currentHistory.value.partial || combined.length > MEKA_HISTORY_DISPLAY_LIMIT } } });
      } else {
        setHistory({ key, value });
      }
    } finally {
      if (historyRequest.current === request) historyRequest.current = undefined;
      if (active(key, epoch)) setHistoryBusy(false);
    }
  }, [active, key, epoch, repositoryId, operations, currentHistory]);

  useEffect(() => {
    if (showingHistory && enabled && canRead && summaryCurrent && !currentHistory && !historyBusy) void readHistory();
  }, [showingHistory, enabled, canRead, summaryCurrent, currentHistory, historyBusy, readHistory]);

  async function openBranches(next: boolean) {
    if (next && execution.canReopen) {
      execution.reopenTask();
      return;
    }
    menuVisible.current = next;
    setMenuOpen(next);
    if (!next || !active(key, epoch) || !operations?.branches || !repositoryId || branchQueryBusy || historyBusy) return;
    setBranches(undefined);
    setBranchQueryBusy(true);
    const value = await operations.branches(repositoryId).catch((): MekaVcsRevisionRead<MekaGitBranches> => ({ kind: 'failed' }));
    if (active(key, epoch)) {
      setBranchQueryBusy(false);
      if (menuVisible.current) setBranches(value);
    }
  }

  async function switchBranch(target: MekaGitBranchChoice) {
    if (!active(key, epoch) || !latest.current.canSwitch || !execution.canStart ||
      !operations?.switchBranch || !operations.receipt || !operations.cancelBranch ||
      !options.confirm || !repositoryId || branches?.kind !== 'ready' || !branches.value.canSwitch || current?.status !== 'current' ||
      !current.entry || branches.value.current !== current.entry.id ||
      !mekaSameCheckout(current.checkout, branches.value.checkout) || current.checkout?.kind === 'unknown') return;
    const choice = branches.value.branches.find((item) => item.name === target.name && item.revision === target.revision);
    if (!choice || (current.checkout?.kind === 'named' && current.checkout.name === choice.name)) return;
    const release = options.acquireWrite();
    if (!release) return;
    const controller = new AbortController();
    branchAbort.current = controller;
    setBranchBusy(true);
    const change: MekaBranchTransition = {
      expectedHead: current.entry.id, expectedBranch: current.checkout?.kind === 'named' ? current.checkout.name : null,
      targetRef: choice.ref, targetOid: choice.revision,
    };
    try {
      const confirmed = await options.confirm({
        title: t('mekaWorkspaceVcs.revision.confirmSwitch'), confirmText: t('mekaWorkspaceVcs.revision.switchBranch'),
        describeContent: true,
        content: <dl className="grid min-w-0 gap-1 break-all text-13">
          <dt>{t('mekaWorkspaceVcs.revision.switchFrom')}</dt>
          <dd>{change.expectedBranch ?? t('mekaWorkspaceVcs.revision.detached')} · {change.expectedHead}</dd>
          <dt>{t('mekaWorkspaceVcs.revision.switchTo')}</dt>
          <dd>{choice.name} · {change.targetOid}</dd>
        </dl>,
      }, controller.signal);
      if (!confirmed || controller.signal.aborted || !active(key, epoch) || !latest.current.canSwitch) return;
      execution.start({
        switchBranch: operations.switchBranch, receipt: operations.receipt, cancelBranch: operations.cancelBranch,
      }, change, choice.name);
    } finally {
      if (branchAbort.current === controller) branchAbort.current = undefined;
      setBranchBusy(false);
      release();
    }
  }

  const branchExecution = { branchDialog: execution.dialog, branchRunning: execution.busy };
  if (!operations || !repositoryId || !repositoryKind) return {
    header: execution.reopen, history: null, showingHistory: false, readBusy: false, ...branchExecution,
  };
  const readLabel = (kind?: MekaVcsRevisionRead<never>['kind']) => t('mekaWorkspaceVcs.revision.' +
    (kind === 'timeout' ? 'timeout' : kind === 'failed' ? 'failed' : kind ? 'unavailable' : 'loading'));
  // main/PSB 返回的具体失败原因优先展示，不能退化成笼统的「版本信息不可用」。
  const readText = (read?: { kind: MekaVcsRevisionRead<never>['kind']; reason?: string }) =>
    read?.reason || readLabel(read?.kind);
  const readReason = (read?: { kind: string; reason?: string }) =>
    read && read.kind !== 'ready' ? read.reason : undefined;
  const checkout = current?.checkout;
  const branchText = checkout?.kind === 'named' ? checkout.name
    : t(checkout?.kind === 'detached' ? 'mekaWorkspaceVcs.revision.detached' : 'mekaWorkspaceVcs.revision.branchUnknown');
  const menuSupported = repositoryKind === 'git' && operations.branches &&
    checkout?.kind !== 'unknown' && !!current?.entry && current.status === 'current';
  const switchSupported = operations.switchBranch && operations.receipt && operations.cancelBranch && options.confirm;
  const branchData = branches?.kind === 'ready' ? branches.value : undefined;
  const matchCurrent = branchData && current?.entry?.id === branchData.current && mekaSameCheckout(checkout, branchData.checkout);
  return {
    showingHistory, readBusy: summaryBusy || historyBusy || branchQueryBusy, changesPanelId: panelId + '-changes', ...branchExecution,
    header: <>
      <div className="flex h-6 min-w-0 items-center gap-2" data-meka-revision-header>
        <span className="shrink-0 font-medium" title={repositoryKind === 'p4' ? t('mekaWorkspaceVcs.revision.p4Coverage') : undefined}>
          {repositoryKind === 'git' ? 'HEAD' : t('mekaWorkspaceVcs.revision.p4Synced')}
          {repositoryKind === 'p4' && <span className="sr-only">. {t('mekaWorkspaceVcs.revision.p4Coverage')}</span>}
        </span>
        {current?.status === 'current' && current.entry ? <span className="flex min-w-0 flex-1 items-center gap-2">
          <MekaRevisionFields entry={current.entry} p4={repositoryKind === 'p4'} />
        </span> : <span className="min-w-0 truncate text-[var(--text-secondary)]" title={readReason(summaryCurrent)}>
          {current ? t(current.status === 'mixed' ? 'mekaWorkspaceVcs.revision.mixed' : 'mekaWorkspaceVcs.revision.currentUnknown')
            : readText(summaryCurrent)}
        </span>}
      </div>
      {(operations.history || repositoryKind === 'git') && <div className="flex h-7 min-w-0 items-center gap-2">
        {operations.history && <SegmentedControl density="sm" role="tablist"
          aria-label={t('mekaWorkspaceVcs.title')} value={page} onValueChange={setPage}
          options={[
            { value: 'changes', label: t('mekaWorkspaceVcs.revision.changes'), 'aria-controls': panelId + '-changes' },
            { value: 'history', label: t('mekaWorkspaceVcs.revision.history'), 'aria-controls': panelId + '-history' },
          ]} />}
        {repositoryKind === 'git' && (menuSupported ? <DropdownMenu open={menuOpen} onOpenChange={(next) => void openBranches(next)}>
          <DropdownMenuTrigger asChild>
            <Button ref={branchTrigger} variant="secondary" size="xs" compact className="ms-auto min-w-0"
              disabled={branchBusy || historyBusy}
              aria-label={execution.canReopen ? t('mekaWorkspaceVcs.revision.switchExecution') : switchSupported && options.canSwitch
                ? t('mekaWorkspaceVcs.revision.switchBranch') + ': ' + branchText : branchText}>
              <GitBranch size={13} aria-hidden="true" className="shrink-0" />
              <span className="truncate">{branchText}</span>
              <ChevronDown size={12} aria-hidden="true" className="shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-60 max-w-64 overflow-y-auto">
            {!branchData || !matchCurrent ? <DropdownMenuItem disabled>
              {branchData ? t('mekaWorkspaceVcs.revision.switchStale') : readText(branches)}
            </DropdownMenuItem> : <>
              {!branchData.branches.length && <DropdownMenuItem disabled>{t('mekaWorkspaceVcs.revision.noBranches')}</DropdownMenuItem>}
              {branchData.branches.map((branch) => <DropdownMenuItem key={branch.name}
                disabled={!switchSupported || !options.canSwitch || !branchData.canSwitch || branchBusy || !execution.canStart ||
                  (checkout?.kind === 'named' && checkout.name === branch.name)}
                onSelect={() => void switchBranch(branch)}>
                <span className="truncate" title={branch.name}>{branch.name}</span>
                {branch.kind === 'remote' && (
                  <span className="ms-auto shrink-0 rounded-[4px] border border-[var(--border-default)] px-1 text-10 text-[var(--text-secondary)]">
                    {t('mekaWorkspaceVcs.revision.remoteBranch')}
                  </span>
                )}
              </DropdownMenuItem>)}
              {branchData.partial && <DropdownMenuItem disabled>{t('mekaWorkspaceVcs.revision.partial')}</DropdownMenuItem>}
              {branchData.branches.length === 1 && !branchData.partial && <DropdownMenuItem disabled data-meka-vcs-branch-sparse>
                {t('mekaWorkspaceVcs.revision.branchListSparse')}
              </DropdownMenuItem>}
            </>}
          </DropdownMenuContent>
        </DropdownMenu> : <span className="ms-auto flex min-w-0 items-center gap-1 text-12 text-[var(--text-secondary)]" title={branchText}>
          <GitBranch size={13} aria-hidden="true" className="shrink-0" /><span className="truncate">{branchText}</span>
        </span>)}
        {!menuSupported && execution.reopen}
      </div>}
    </>,
    history: showingHistory && <div id={panelId + '-history'} role="tabpanel" aria-label={t('mekaWorkspaceVcs.revision.history')}>
      {currentHistory?.kind === 'ready' ? <>
        {currentHistory.value.entries.length ? <ul className="divide-y divide-[color:var(--border-default)]">
          {currentHistory.value.entries.map((entry) => <li key={entry.id} className="flex min-w-0 items-center gap-2 py-1.5">
            <MekaRevisionFields entry={entry} p4={repositoryKind === 'p4'} />
          </li>)}
        </ul> : <p className="py-1 text-[var(--text-secondary)]">{t('mekaWorkspaceVcs.revision.noHistory')}</p>}
        {currentHistory.value.partial && <p className="py-1 text-[var(--text-secondary)]">{t('mekaWorkspaceVcs.revision.partial')}</p>}
        {historyTailStatus && <p role="status" title={readReason(historyTailStatus)}>{readText(historyTailStatus)}</p>}
        {currentHistory.value.next && <Button size="xs" variant="secondary" aria-disabled={historyBusy}
          onClick={() => void readHistory(currentHistory.value.next)}>{t('mekaWorkspaceVcs.revision.loadMore')}</Button>}
      </> : <p role="status" className="py-1 text-[var(--text-secondary)]" title={readReason(currentHistory)}>{readText(currentHistory)}</p>}
    </div>,
  };
}
