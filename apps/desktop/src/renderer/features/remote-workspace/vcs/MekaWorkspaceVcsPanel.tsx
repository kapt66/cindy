import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Ellipsis, GitBranch, Info, LockKeyhole } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { isWindowShown, useWindowShown, useWindowVisible } from '@/hooks/useWindowVisible';
import { toast } from '@/lib/toast';
import {
  mekaVcsRepositoryView,
  mekaVcsRevertBlocked,
  mekaVcsRevertSnapshot,
} from '../../../../shared/meka-workspace-vcs';
import type {
  MekaVcsRepository,
  MekaVcsRequest,
  MekaVcsResult,
  MekaVcsSnapshot,
  MekaVcsWorkspaceSnapshot,
} from '../../../../shared/meka-workspace-vcs';
import {
  isMekaVcsManagedRestorePath,
  type MekaVcsExecutionAction,
} from '../../../../shared/meka-workspace-vcs-execution';
import { psbBridgeHasMethod, tryGetPsbRemoteBridge } from '../bridge';
import { MekaVcsChangeTree, type MekaVcsChangeListMode } from './MekaVcsChangeTree';
import { MekaVcsDiffPane, type MekaVcsDiffPaneState } from './MekaVcsDiffPane';
import { useMekaExecutionTask } from '../operations/useMekaExecutionTask';
import { useMekaVcsRevision } from './MekaVcsRevisionView';
import { createMekaVcsRevisionOperations } from './mekaVcsRevisionBridge';
import {
  useMekaVcsExecution,
  type MekaVcsExecutionSource,
  type MekaVcsRestoreSelection,
} from './MekaVcsExecution';

export interface MekaWorkspaceVcsPanelProps {
  readonly workspaceId: string;
  readonly mekaBindingKey?: string;
  readonly canWrite: boolean;
  readonly enabled?: boolean;
}

type MekaVcsOutcome =
  | 'accepted'
  | 'stale'
  | 'rejected'
  | 'unknown'
  | 'unsupported'
  | 'clean'
  | 'notSent'
  | 'gitRevertUnavailable';
type MekaVcsCatalogue = Extract<MekaVcsResult, { kind: 'catalogue' }>;
type MekaVcsPendingRead = {
  repositoryId: string;
  activation: number;
  foreground: number;
  result: Promise<{ result: MekaVcsResult; requestedAt: number }>;
};
const MEKA_VCS_REVERT_FRESH_MS = 60_000;
const MEKA_VCS_REFRESH_DELAYS = [30_000, 60_000, 120_000] as const;
const MEKA_VCS_CATALOGUE_RENEW_MS = 5 * 60_000;
/** 右侧 Diff 的最小可用宽度（面板自身宽度，不是窗口宽度）。 */
export const MEKA_VCS_DIFF_MIN_WIDTH = 720;
/** 窄于这个宽度时，仓库操作条的「还原」收进溢出菜单。 */
export const MEKA_VCS_NARROW_WIDTH = 520;

/**
 * catalogue 能力标志缺失时的降级推断。
 *
 * 只允许用于 `catalogue.partial === true` 的现代响应：目录被截断时能力字段可能没带，
 * 但随后的 `readRepository` 已经带回 `ahead/behind`。字段缺省本身不是“超时”证据——
 * 旧 PSB/旧客户端同样缺字段，必须隐藏写按钮，不能按缺省猜能力。
 */
function inferMekaSyncActions(
  kind: 'p4' | 'git' | undefined,
  snapshot: Pick<MekaVcsRepository, 'ahead' | 'behind' | 'upstream'> | undefined,
): MekaVcsCatalogue['repositorySyncActions'] {
  if (!kind || !snapshot) return undefined;
  if (kind === 'p4') return snapshot.behind === undefined ? undefined : (['pull'] as const);
  return snapshot.ahead === undefined || snapshot.behind === undefined
    ? undefined
    : (['fetch', 'pull', 'push'] as const);
}
const MEKA_VCS_MAX_UNCONFIRMED = 256;
const mekaVcsWriteBlocks = new Set<string>();
const mekaVcsWriteBlockListeners = new Set<() => void>();
let mekaVcsBlockOwner = getDataOwnerGeneration();
let mekaVcsBlockAll = false;

function subscribeMekaVcsWriteBlocks(listener: () => void) {
  mekaVcsWriteBlockListeners.add(listener);
  const unsubscribeOwner = subscribeDataOwnerGeneration(listener);
  return () => {
    mekaVcsWriteBlockListeners.delete(listener);
    unsubscribeOwner();
  };
}

function mekaVcsBlockKey(targetKey: string, repositoryId?: string) {
  return JSON.stringify([targetKey, repositoryId]);
}

function mekaVcsWriteBlocked(targetKey: string, repositoryId?: string) {
  return (
    isDataOwnerGenerationCurrent(mekaVcsBlockOwner) &&
    (mekaVcsBlockAll ||
      mekaVcsWriteBlocks.has(mekaVcsBlockKey(targetKey)) ||
      mekaVcsWriteBlocks.has(mekaVcsBlockKey(targetKey, repositoryId)))
  );
}

function blockMekaVcsWrite(targetKey: string, repositoryId?: string) {
  if (!isDataOwnerGenerationCurrent(mekaVcsBlockOwner)) {
    mekaVcsBlockOwner = getDataOwnerGeneration();
    mekaVcsWriteBlocks.clear();
    mekaVcsBlockAll = false;
  }
  if (mekaVcsWriteBlocks.size < MEKA_VCS_MAX_UNCONFIRMED) {
    mekaVcsWriteBlocks.add(mekaVcsBlockKey(targetKey, repositoryId));
  } else {
    mekaVcsBlockAll = true;
  }
  for (const listener of mekaVcsWriteBlockListeners) listener();
}

function mekaVcsRepositoryName(repo: MekaVcsRepository): string {
  let path = repo.label.trim().replaceAll('\\', '/');
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return '';
    }
  } else if (repo.kind === 'git') {
    path = path.replace(/^(?:[^/@:\s]+@)?(?:\[[^\]]+\]|[^/:\s]+):(?=[^/])/u, '');
  }
  const segments = path.split('/').filter(Boolean);
  if (repo.kind === 'p4') {
    if (segments.at(-1) === '...') segments.pop();
    if (path.startsWith('//') && segments.length === 1) return '';
  }
  const name = segments.at(-1)?.trim() ?? '';
  if (name === '.' || name === '..' || name === '...' || /^[a-z]:$/iu.test(name)) return '';
  return repo.kind === 'git' ? name.replace(/\.git$/iu, '') : name;
}

function mekaVcsRepositoryLabel(
  repo: MekaVcsRepository,
  repositories: readonly MekaVcsRepository[],
): string {
  const name = mekaVcsRepositoryName(repo);
  if (!name || repo.kind !== 'git' || repo.rootCheckout) return name;
  const normalize = (value: string) => {
    const segments = value
      .replaceAll('\\', '/')
      .split('/')
      .filter((segment) => segment !== '.');
    return !segments.length ||
      segments.every((segment) => segment && segment !== '..' && !segment.includes(':'))
      ? segments.join('/')
      : undefined;
  };
  const path = normalize(repo.relPath);
  if (!path) return name;
  const parents = repositories
    .flatMap((candidate) => {
      if (candidate.kind !== 'git' || !candidate.rootCheckout) return [];
      const root = normalize(candidate.relPath);
      return root !== undefined && (root ? path.startsWith(root + '/') : true)
        ? [{ candidate, root }]
        : [];
    })
    .sort((left, right) => right.root.length - left.root.length);
  const parent = parents[0];
  const parentName =
    parent && parent.root.length !== parents[1]?.root.length
      ? mekaVcsRepositoryName(parent.candidate)
      : '';
  return parentName ? parentName + ': ' + name : name;
}

export type MekaVcsDisplayReadResult =
  | { readonly kind: 'snapshot'; readonly snapshot: MekaVcsWorkspaceSnapshot }
  | MekaVcsCatalogue
  | { readonly kind: 'readFailed' | 'unavailable' | 'mekaReadTimeout' };

type MekaVcsDisplayAction =
  | Omit<Extract<MekaVcsRequest, { action: 'pull' }>, 'workspaceId'>
  | Omit<Extract<MekaVcsRequest, { action: 'fetch' }>, 'workspaceId'>
  | Omit<Extract<MekaVcsRequest, { action: 'push' }>, 'workspaceId'>
  | Omit<Extract<MekaVcsRequest, { action: 'prepareRevert' }>, 'workspaceId'>
  | Omit<Extract<MekaVcsRequest, { action: 'revert' }>, 'workspaceId'>;

export interface MekaWorkspaceVcsDisplayProps {
  readonly targetKey: string;
  readonly mekaWriteScope?: string;
  readonly enabled?: boolean;
  readonly readSnapshot: () => Promise<MekaVcsDisplayReadResult>;
  readonly mekaReadRepository?: (repositoryId: string) => Promise<MekaVcsResult>;
  readonly mekaRevisionSource?: {
    workspaceId: string;
    call: (request: MekaVcsRequest) => Promise<MekaVcsResult>;
  };
  readonly mekaReadFileDiff?: (repositoryId: string, path: string) => Promise<MekaVcsResult>;
  /** 本地/测试入口可直接声明文件差异能力；远程入口以 catalogue.fileDiff 为准。 */
  readonly mekaFileDiff?: boolean;
  readonly mekaExecutionSource?: MekaVcsExecutionSource;
  readonly mekaRequireTrackedWrites?: boolean;
  readonly unavailableLabel: string;
  readonly readOnlyLabel?: string;
  readonly mekaScopeNotes?: readonly string[];
  readonly writeAccess?: {
    readonly allowed: boolean;
    readonly run: (action: MekaVcsDisplayAction) => Promise<MekaVcsResult>;
    readonly confirm: ReturnType<typeof useConfirmDialog>['confirm'];
  };
}

export function MekaWorkspaceVcsPanel(props: MekaWorkspaceVcsPanelProps) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const { workspaceId, enabled, canWrite, mekaBindingKey } = props;
  const bridge = tryGetPsbRemoteBridge();
  const mekaWorkspaceVcs = psbBridgeHasMethod(bridge, 'mekaWorkspaceVcs')
    ? bridge.mekaWorkspaceVcs
    : undefined;
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const readSnapshot = useCallback(async (): Promise<MekaVcsDisplayReadResult> => {
    if (!mekaWorkspaceVcs || !isDataOwnerGenerationCurrent(owner)) return { kind: 'readFailed' };
    const result = await mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
    if (!isDataOwnerGenerationCurrent(owner)) return { kind: 'readFailed' };
    return result.kind === 'catalogue'
      ? result
      : {
          kind:
            result.kind === 'mekaReadUnsupported'
              ? 'unavailable'
              : result.kind === 'mekaReadTimeout'
                ? result.kind
                : 'readFailed',
        };
  }, [mekaWorkspaceVcs, workspaceId, owner]);
  const mekaReadRepository = useCallback(
    async (repositoryId: string): Promise<MekaVcsResult> => {
      if (!mekaWorkspaceVcs || !isDataOwnerGenerationCurrent(owner)) return { kind: 'unavailable' };
      const result = await mekaWorkspaceVcs({
        action: 'readRepository',
        workspaceId,
        repositoryId,
      });
      if (!isDataOwnerGenerationCurrent(owner)) return { kind: 'unavailable' };
      return result.kind === 'repository' &&
        (result.workspaceId !== workspaceId || result.snapshot.repositoryId !== repositoryId)
        ? { kind: 'readFailed' }
        : result;
    },
    [mekaWorkspaceVcs, workspaceId, owner],
  );
  const mekaRevisionSource = useMemo(
    () =>
      !mekaWorkspaceVcs
        ? undefined
        : {
            workspaceId,
            async call(request: MekaVcsRequest): Promise<MekaVcsResult> {
              if (request.workspaceId !== workspaceId || !isDataOwnerGenerationCurrent(owner))
                return { kind: 'unavailable' };
              const result = await mekaWorkspaceVcs(request);
              return isDataOwnerGenerationCurrent(owner) ? result : { kind: 'unavailable' };
            },
          },
    [mekaWorkspaceVcs, workspaceId, owner],
  );
  const mekaReadFileDiff = useCallback(
    async (repositoryId: string, path: string): Promise<MekaVcsResult> => {
      if (!mekaWorkspaceVcs || !isDataOwnerGenerationCurrent(owner)) return { kind: 'unavailable' };
      const result = await mekaWorkspaceVcs({
        action: 'readFileDiff',
        workspaceId,
        repositoryId,
        path,
      });
      return isDataOwnerGenerationCurrent(owner) ? result : { kind: 'unavailable' };
    },
    [mekaWorkspaceVcs, workspaceId, owner],
  );
  return (
    <MekaWorkspaceVcsDisplay
      targetKey={JSON.stringify([workspaceId, mekaBindingKey, owner.dataOwnerId, owner.generation])}
      mekaWriteScope={JSON.stringify([workspaceId, owner.dataOwnerId, owner.generation])}
      enabled={enabled}
      readSnapshot={readSnapshot}
      mekaReadRepository={mekaReadRepository}
      mekaRevisionSource={mekaRevisionSource}
      mekaReadFileDiff={mekaReadFileDiff}
      mekaExecutionSource={mekaRevisionSource}
      mekaRequireTrackedWrites
      unavailableLabel={t('mekaWorkspaceVcs.unavailable')}
      writeAccess={
        mekaWorkspaceVcs
          ? {
              allowed: canWrite,
              run: (action) =>
                isDataOwnerGenerationCurrent(owner)
                  ? mekaWorkspaceVcs({ ...action, workspaceId })
                  : Promise.resolve({ kind: 'rejected' }),
              confirm,
            }
          : undefined
      }
    />
  );
}

export function MekaWorkspaceVcsDisplay(props: MekaWorkspaceVcsDisplayProps) {
  return <MekaWorkspaceVcsContent key={props.targetKey} {...props} />;
}

function MekaWorkspaceVcsContent({
  targetKey,
  mekaWriteScope = targetKey,
  enabled = true,
  readSnapshot,
  mekaReadRepository,
  mekaRevisionSource,
  mekaReadFileDiff,
  mekaFileDiff,
  mekaExecutionSource,
  mekaRequireTrackedWrites,
  unavailableLabel,
  readOnlyLabel,
  mekaScopeNotes,
  writeAccess,
}: MekaWorkspaceVcsDisplayProps) {
  const { t } = useTranslation();
  const canWrite = writeAccess?.allowed === true;
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [readState, setReadState] = useState<
    'loading' | 'ready' | 'readFailed' | 'unavailable' | 'mekaReadTimeout'
  >('loading');
  const [view, setView] = useState<MekaVcsWorkspaceSnapshot>();
  const [mekaCatalogue, setMekaCatalogue] = useState<MekaVcsCatalogue>();
  const [mekaDetail, setMekaDetail] = useState<{
    repositoryId: string;
    result: MekaVcsResult;
    requestedAt: number;
  }>();
  const [mekaExpiredDetail, setMekaExpiredDetail] = useState<typeof mekaDetail>();
  const [mekaReadAttempt, setMekaReadAttempt] = useState<{
    repositoryId: string;
    kind: MekaVcsResult['kind'];
    failures: number;
  }>();
  const [mekaReading, setMekaReading] = useState(false);
  const [mekaRefresh, requestMekaRefresh] = useState(0);
  const [mekaRevisionEpoch, setMekaRevisionEpoch] = useState(0);
  const [mekaInvalidated, setMekaInvalidated] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 变更列表：默认树状；平铺显示完整相对路径。 */
  const [mekaChangeMode, setMekaChangeMode] = useState<MekaVcsChangeListMode>('tree');
  const [mekaSelectedPath, setMekaSelectedPath] = useState<string | undefined>();
  const [mekaDiff, setMekaDiff] = useState<{ key: string; state: MekaVcsDiffPaneState }>();
  const [mekaWide, setMekaWide] = useState(false);
  const [mekaNarrow, setMekaNarrow] = useState(false);
  const mekaContentRef = useRef<HTMLDivElement>(null);
  const mekaDiffCache = useRef(new Map<string, MekaVcsResult>());
  const mekaDiffInFlight = useRef(new Map<string, Promise<MekaVcsResult>>());
  const mekaDiffSequence = useRef(0);
  const mekaShown = useWindowShown();
  const mekaFocused = useWindowVisible(!!mekaReadRepository && enabled);
  const [mekaOnline, setMekaOnline] = useState(() => navigator.onLine);
  const mekaForeground = !mekaReadRepository || (mekaShown && mekaFocused && mekaOnline);
  const mekaForegroundGeneration = useRef(0);
  const mekaCatalogueRequestedAt = useRef(0);
  const mekaCatalogueRenewAfter = useRef(0);
  const mounted = useRef(false);
  const activation = useRef(0);
  const mekaCatalogueActivation = useRef(-1);
  const mekaPendingRead = useRef<MekaVcsPendingRead | undefined>(undefined);
  const mekaActiveRead = useRef<Promise<unknown> | undefined>(undefined);
  const mekaSelectedRepository = useRef<string | undefined>(undefined);
  const locked = useRef(false);
  const mekaBranchRunning = useRef(false);
  const access = useRef({ enabled, canWrite });
  access.current = { enabled, canWrite };
  const mekaSerialRead = useCallback(
    async <Result,>(
      task: () => Promise<Result>,
      allowed: () => boolean,
      unavailable: Result,
    ): Promise<Result> => {
      while (mekaActiveRead.current) {
        await mekaActiveRead.current.catch(() => undefined);
        if (!allowed()) return unavailable;
      }
      if (!allowed()) return unavailable;
      const pending = Promise.resolve()
        .then(() => (allowed() ? task() : unavailable))
        .finally(() => {
          if (mekaActiveRead.current === pending) mekaActiveRead.current = undefined;
        });
      mekaActiveRead.current = pending;
      return pending;
    },
    [],
  );
  useEffect(() => {
    if (!mekaReadRepository) return;
    const update = () => setMekaOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, [mekaReadRepository]);
  useEffect(() => {
    mekaForegroundGeneration.current += 1;
  }, [mekaForeground]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /**
   * 宽度门槛：Diff 只在**面板自身**够宽时显示（不是窗口宽度）。
   * 720px 以下卸载右栏、不发起差异读取；窄于 520px 时还原入口收进溢出菜单。
   */
  useEffect(() => {
    const node = mekaContentRef.current;
    if (!node) return;
    let live = true;
    const apply = (width: number) => {
      if (!live || !Number.isFinite(width) || width <= 0) return;
      setMekaWide(width >= MEKA_VCS_DIFF_MIN_WIDTH);
      setMekaNarrow(width < MEKA_VCS_NARROW_WIDTH);
    };
    apply(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      apply(entry?.contentRect.width ?? node.getBoundingClientRect().width);
    });
    observer.observe(node);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!enabled || !mekaShown) return;
    let live = true;
    let visible = false;
    async function syncVisibility() {
      const next = document.visibilityState !== 'hidden';
      if (visible === next) return;
      visible = next;
      const version = ++activation.current;
      setView(undefined);
      setMekaCatalogue(undefined);
      setMekaDetail(undefined);
      setMekaReadAttempt(undefined);
      setMekaInvalidated(false);
      setMekaReading(false);
      setReadState('loading');
      if (!next) return;
      const mekaOwner = getDataOwnerGeneration();
      await Promise.resolve();
      const current = () =>
        live &&
        activation.current === version &&
        access.current.enabled &&
        document.visibilityState !== 'hidden' &&
        (!mekaReadRepository || isDataOwnerGenerationCurrent(mekaOwner));
      if (!current()) return;
      try {
        const started = Date.now();
        const result = await readSnapshot();
        if (!current()) return;
        if (result.kind === 'snapshot' || result.kind === 'catalogue') {
          mekaCatalogueActivation.current = version;
          mekaCatalogueRequestedAt.current = started;
          mekaCatalogueRenewAfter.current = started;
          setMekaCatalogue(result.kind === 'catalogue' ? result : undefined);
          setView(
            result.kind === 'snapshot'
              ? result.snapshot
              : {
                  repositories: result.repositories,
                  snapshots: [],
                  filesSupported: false,
                  verifiedGitRevert: false,
                },
          );
          setReadState('ready');
        } else {
          setReadState(result.kind);
        }
      } catch {
        if (current()) setReadState('readFailed');
      }
    }
    const handleVisibility = () => void syncVisibility();
    handleVisibility();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      live = false;
      activation.current += 1;
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, mekaShown, readSnapshot, mekaReadRepository]);

  const repos = view?.repositories ?? [];
  const selected = repos.find((repo) => repo.id === selectedId) ?? repos[0];
  const repositoryId = selected?.id;
  mekaSelectedRepository.current = repositoryId;
  const mekaSelectedDetail = mekaDetail?.repositoryId === repositoryId ? mekaDetail : undefined;
  const mekaAttempt = mekaReadAttempt?.repositoryId === repositoryId ? mekaReadAttempt : undefined;
  const mekaAttemptRef = useRef(mekaAttempt);
  mekaAttemptRef.current = mekaAttempt;
  const mekaDetailResult = mekaSelectedDetail?.result;
  const repositoryReady = mekaDetailResult?.kind === 'repository' ? mekaDetailResult : undefined;
  const mekaView =
    view && repositoryReady
      ? {
          ...view,
          filesSupported: repositoryReady.filesSupported,
          verifiedGitRevert: repositoryReady.verifiedGitRevert,
          mekaGitRevertContentProof: repositoryReady.mekaGitRevertContentProof,
        }
      : view;
  const mekaP4OpenedOnly = selected?.kind === 'p4' && mekaCatalogue?.p4OpenedOnly === true;
  const mekaCanReadRepository =
    mekaCatalogue?.singleRepositorySnapshot === true &&
    selected?.available === true &&
    (selected.kind === 'git' || mekaP4OpenedOnly);
  useEffect(() => {
    if (
      !enabled ||
      !mekaForeground ||
      readState !== 'ready' ||
      !mekaReadRepository ||
      !repositoryId ||
      !mekaCanReadRepository
    )
      return;
    const readRepository = mekaReadRepository;
    const selectedRepositoryId = repositoryId;
    const version = activation.current;
    const foreground = mekaForegroundGeneration.current;
    if (mekaCatalogueActivation.current !== version) return;
    const mekaOwner = getDataOwnerGeneration();
    let live = true;
    const matches = () =>
      access.current.enabled &&
      activation.current === version &&
      mekaForegroundGeneration.current === foreground &&
      isWindowShown() &&
      document.hasFocus() &&
      navigator.onLine &&
      mekaSelectedRepository.current === repositoryId &&
      isDataOwnerGenerationCurrent(mekaOwner);
    const current = () => live && matches();
    async function readSelected() {
      if (!current() || locked.current || mekaAttemptRef.current?.kind === 'mekaReadUnsupported')
        return;
      let pending = mekaPendingRead.current;
      setMekaReading(true);
      while (
        pending &&
        (pending.repositoryId !== repositoryId ||
          pending.activation !== version ||
          pending.foreground !== foreground)
      ) {
        await pending.result;
        if (!current()) return;
        pending = mekaPendingRead.current;
      }
      if (!current()) return;
      if (!pending) {
        const result = mekaSerialRead(
          async (): Promise<{ result: MekaVcsResult; requestedAt: number }> => {
            if (Date.now() - mekaCatalogueRequestedAt.current >= MEKA_VCS_CATALOGUE_RENEW_MS) {
              if (Date.now() < mekaCatalogueRenewAfter.current) {
                return { result: { kind: 'unavailable' } as const, requestedAt: performance.now() };
              }
              const started = Date.now();
              mekaCatalogueRenewAfter.current = started + MEKA_VCS_REFRESH_DELAYS[2];
              const catalogue = await readSnapshot();
              if (!matches())
                return { result: { kind: 'unavailable' } as const, requestedAt: performance.now() };
              if (catalogue.kind !== 'catalogue') {
                return {
                  result: { kind: catalogue.kind === 'snapshot' ? 'readFailed' : catalogue.kind },
                  requestedAt: performance.now(),
                };
              }
              mekaCatalogueRequestedAt.current = started;
              setMekaCatalogue(catalogue);
              setView(
                (previous) => previous && { ...previous, repositories: catalogue.repositories },
              );
              const repo = catalogue.repositories.find((item) => item.id === selectedRepositoryId);
              if (
                !catalogue.singleRepositorySnapshot ||
                !repo ||
                !repo.available ||
                (repo.kind === 'p4' && !catalogue.p4OpenedOnly)
              ) {
                return {
                  result: { kind: 'mekaReadUnsupported' } as const,
                  requestedAt: performance.now(),
                };
              }
            }
            const requestedAt = performance.now();
            return { result: await readRepository(selectedRepositoryId), requestedAt };
          },
          matches,
          { result: { kind: 'unavailable' }, requestedAt: performance.now() },
        )
          .catch(() => ({
            result: { kind: 'readFailed' } as const,
            requestedAt: performance.now(),
          }))
          .finally(() => {
            if (mekaPendingRead.current?.result === result) mekaPendingRead.current = undefined;
          });
        pending = { repositoryId: selectedRepositoryId, activation: version, foreground, result };
        mekaPendingRead.current = pending;
      }
      const { result, requestedAt } = await pending.result;
      if (!current()) return;
      if (result.kind === 'repository') {
        setMekaDetail({ repositoryId: pending.repositoryId, result, requestedAt });
        setMekaInvalidated(false);
      }
      setMekaReadAttempt((previous) => ({
        repositoryId: selectedRepositoryId,
        kind: result.kind,
        failures:
          result.kind === 'repository'
            ? 0
            : Math.min(
                2,
                (previous?.repositoryId === selectedRepositoryId ? previous.failures : 0) + 1,
              ),
      }));
      setMekaReading(false);
    }
    void readSelected();
    return () => {
      live = false;
    };
  }, [
    enabled,
    mekaForeground,
    readState,
    readSnapshot,
    mekaReadRepository,
    repositoryId,
    mekaCanReadRepository,
    mekaRefresh,
    mekaSerialRead,
  ]);
  useEffect(() => {
    if (!enabled || mekaSelectedDetail?.result.kind !== 'repository') return;
    const left = MEKA_VCS_REVERT_FRESH_MS - (performance.now() - mekaSelectedDetail.requestedAt);
    const timer = window.setTimeout(
      () => setMekaExpiredDetail(mekaSelectedDetail),
      Math.max(0, left),
    );
    return () => window.clearTimeout(timer);
  }, [enabled, mekaSelectedDetail]);
  const mekaFreshRevert = () =>
    !mekaReadRepository ||
    (!!mekaSelectedDetail &&
      mekaExpiredDetail !== mekaSelectedDetail &&
      performance.now() - mekaSelectedDetail.requestedAt < MEKA_VCS_REVERT_FRESH_MS);
  const snapshots = new Map(
    (repositoryReady ? [repositoryReady.snapshot] : (view?.snapshots ?? [])).map((snapshot) => [
      snapshot.repositoryId,
      snapshot,
    ]),
  );
  const selectedSnapshot = selected ? snapshots.get(selected.id) : undefined;
  const current =
    mekaView && selectedSnapshot ? mekaVcsRepositoryView(mekaView, selectedSnapshot) : undefined;
  const mekaSelectedChange =
    mekaSelectedPath === undefined
      ? undefined
      : current?.changes.find((change) => change.path === mekaSelectedPath);
  /**
   * 只有显式能力才开 Diff：本地/测试入口的 `mekaFileDiff`，或 catalogue 的 `fileDiff === true`。
   * `fileDiff` 缺省既可能来自 partial 目录，也可能是旧 PSB/旧客户端；后者不能开右栏，
   * 否则选中文件后只会得到 `mekaReadUnsupported` 或 65s 空转。
   */
  const mekaDiffSupported = mekaFileDiff === true || mekaCatalogue?.fileDiff === true;
  const visible = () => mounted.current && access.current.enabled && isWindowShown();
  const mekaWriteUnknown = useSyncExternalStore(subscribeMekaVcsWriteBlocks, () =>
    mekaVcsWriteBlocked(mekaWriteScope, repositoryId),
  );
  useEffect(() => {
    setMekaSelectedPath(undefined);
    setMekaDiff(undefined);
    mekaDiffSequence.current += 1;
  }, [repositoryId]);
  useEffect(() => {
    if (!mekaInvalidated) return;
    // 写操作后不再信任旧文件差异缓存；选中文件仍在时由 diff 效果按新 scannedAt 重取。
    mekaDiffCache.current.clear();
    mekaDiffInFlight.current.clear();
    setMekaDiff(undefined);
    mekaDiffSequence.current += 1;
  }, [mekaInvalidated]);
  const mekaFreshRead =
    !mekaReadRepository ||
    (mekaCanReadRepository &&
      !mekaInvalidated &&
      mekaCatalogueActivation.current === activation.current &&
      mekaForeground &&
      mekaAttempt?.kind === 'repository' &&
      !mekaReading);
  const canOperate =
    enabled && !busy && !mekaWriteUnknown && mekaFreshRead && readState === 'ready';
  const mekaShowWrites =
    !mekaRequireTrackedWrites &&
    !mekaExecutionSource &&
    !!writeAccess &&
    canWrite &&
    (mekaReadRepository
      ? mekaCatalogue?.singleRepositorySnapshot === true
      : repos.some((repo) => repo.available && !!snapshots.get(repo.id)?.scannedAt));
  const mekaRepositoryWritable =
    canOperate && !mekaInvalidated && selected?.available && current?.scanState === 'ok';
  /**
   * 同步动作能力优先取 PSB catalogue 的显式声明；只有 `partial === true`（现代响应被截断）
   * 且当前仓库快照已证明 ahead/behind 时才推断。旧 PSB/旧客户端的 `undefined` 必须保持隐藏。
   * 计数同样来自当前仓库快照；未知时按钮不带数字，不把未知画成 0。
   */
  const mekaSyncActions =
    mekaCatalogue?.repositorySyncActions ??
    (mekaCatalogue?.partial === true ? inferMekaSyncActions(selected?.kind, current) : undefined);
  /**
   * 仓库级同步按钮（获取/拉取/推送）使用 PSB 新增的 repository actions，不经过托管批量执行；
   * 因此即使远程面板带 `mekaExecutionSource`，只要 catalogue 显式声明或快照能推断出同步能力就展示。
   * 旧 PSB 没有 `repositorySyncActions` 且没有 ahead/behind → 保持原「更新/还原」按钮路径。
   */
  const mekaShowSyncWrites = !!writeAccess && canWrite && mekaSyncActions !== undefined;
  const mekaBehind = current?.behind ?? null;
  const mekaAhead = current?.ahead ?? null;
  const mekaUpstream = current?.upstream ?? selected?.upstream ?? null;
  const mekaPullLabel =
    mekaBehind !== null
      ? t('mekaWorkspaceVcs.pullWithCount', { count: mekaBehind })
      : t('mekaWorkspaceVcs.pullNow');
  const mekaPushLabel =
    mekaAhead !== null
      ? t('mekaWorkspaceVcs.pushWithCount', { count: mekaAhead })
      : t('mekaWorkspaceVcs.push');
  const mekaReadOnly =
    readOnlyLabel ?? (writeAccess && !canWrite ? t('mekaWorkspaceVcs.readOnly') : undefined);
  const mekaSupportsRevision = mekaCatalogue?.repositoryRevisions === true;
  const mekaSupportsBranchSwitch = mekaCatalogue?.verifiedGitBranchSwitch === true;
  const repositoryKind = selected?.kind;
  const mekaRevisionOperations = useMemo(() => {
    if (!mekaRevisionSource || !repositoryId || !repositoryKind || !mekaSupportsRevision)
      return undefined;
    return createMekaVcsRevisionOperations(
      mekaRevisionSource.workspaceId,
      { id: repositoryId, kind: repositoryKind },
      mekaSupportsBranchSwitch,
      (request) => {
        if (
          request.action === 'switchGitBranch' ||
          request.action === 'readGitBranchSwitchReceipt' ||
          request.action === 'cancelGitBranchSwitch'
        ) {
          return mekaRevisionSource.call(request);
        }
        const version = activation.current;
        const foreground = mekaForegroundGeneration.current;
        return mekaSerialRead<MekaVcsResult>(
          () => mekaRevisionSource.call(request),
          () =>
            access.current.enabled &&
            !locked.current &&
            mekaSelectedRepository.current === repositoryId &&
            activation.current === version &&
            mekaForegroundGeneration.current === foreground &&
            isWindowShown() &&
            document.hasFocus() &&
            navigator.onLine,
          { kind: 'unavailable' },
        );
      },
    );
  }, [
    mekaRevisionSource,
    repositoryId,
    repositoryKind,
    mekaSupportsRevision,
    mekaSupportsBranchSwitch,
    mekaSerialRead,
  ]);
  const mekaCurrentOwner = getDataOwnerGeneration();
  const mekaCurrentScope = () =>
    visible() &&
    isDataOwnerGenerationCurrent(mekaCurrentOwner) &&
    mekaSelectedRepository.current === repositoryId &&
    document.hasFocus() &&
    navigator.onLine;
  const mekaExecutionCatalogue =
    readState === 'ready' &&
    mekaCatalogueActivation.current === activation.current &&
    mekaCatalogue?.singleRepositorySnapshot &&
    !mekaCatalogue.partial &&
    repos.length > 0
      ? new Map(
          repos.map((repo) => [
            repo.id,
            {
              kind: repo.kind,
              label: t('mekaWorkspaceVcs.' + repo.kind, {
                name: mekaVcsRepositoryLabel(repo, repos),
              }),
              relPath: repo.relPath,
              available: repo.available,
            },
          ]),
        )
      : undefined;
  const mekaExecutionActions: readonly MekaVcsExecutionAction[] = mekaExecutionCatalogue
    ? [
        ...(mekaCatalogue?.mekaVcsBatchExecutionActions ?? []),
        ...(mekaCatalogue?.mekaVcsExecutionActions?.includes('restore-file')
          ? ['restore-file' as const]
          : []),
      ]
    : [];
  const mekaCanUseRestore = (file: MekaVcsSnapshot['changes'][number]) =>
    selected?.kind === 'git' &&
    selected.available &&
    !!repositoryReady &&
    current?.scanState === 'ok' &&
    current.selectedRepositoryId === repositoryId &&
    mekaCurrentScope() &&
    canWrite &&
    canOperate &&
    mekaFreshRevert() &&
    mekaExecutionActions.includes('restore-file') &&
    Date.now() - mekaCatalogueRequestedAt.current < MEKA_VCS_CATALOGUE_RENEW_MS &&
    !mekaBranchRunning.current &&
    current.filesSupported &&
    current.verifiedGitRevert === true &&
    current.mekaGitRevertContentProof === true &&
    !current.coverage &&
    !current.truncated &&
    current.total === current.changes.length &&
    current.changes.includes(file) &&
    current.changes.filter((change) => change.path === file.path).length === 1 &&
    file.kind === 'file' &&
    isMekaVcsManagedRestorePath(file.path) &&
    file.previousPath === undefined &&
    !['move', 'conflicted', 'untracked', 'add'].includes(file.action) &&
    !file.code?.includes('A');
  const mekaExecution = useMekaVcsExecution({
    scope: targetKey,
    writeScope: mekaWriteScope,
    source: mekaExecutionSource,
    authorized: canWrite,
    catalogue: mekaExecutionCatalogue,
    actions: mekaExecutionActions,
    canRestore: (restore: MekaVcsRestoreSelection) =>
      restore.repositoryId === repositoryId &&
      restore.snapshot.scannedAt === current?.scannedAt &&
      restore.snapshot.changes.length === 1 &&
      restore.snapshot.changes[0].path === restore.relativePath &&
      mekaCanUseRestore(restore.snapshot.changes[0]),
    ownerCurrent: () => isDataOwnerGenerationCurrent(mekaCurrentOwner),
    current: () =>
      visible() &&
      isDataOwnerGenerationCurrent(mekaCurrentOwner) &&
      document.hasFocus() &&
      navigator.onLine,
    visible: enabled && mekaForeground,
    writeBlocked: mekaWriteUnknown,
    canStart: () =>
      !!mekaExecutionCatalogue &&
      mekaCatalogueActivation.current === activation.current &&
      Date.now() - mekaCatalogueRequestedAt.current < MEKA_VCS_CATALOGUE_RENEW_MS &&
      !locked.current &&
      !mekaBranchRunning.current &&
      !mekaVcsWriteBlocked(mekaWriteScope) &&
      !repos.some(({ id }) => mekaVcsWriteBlocked(mekaWriteScope, id)),
    blockWrite: () => {
      if (isDataOwnerGenerationCurrent(mekaCurrentOwner)) blockMekaVcsWrite(mekaWriteScope);
    },
    confirm: writeAccess?.confirm,
    refreshSelected: (status) => {
      if (
        !mekaCurrentScope() ||
        !status.rows.some((row) => row.repositoryId === repositoryId && row.state === 'succeeded')
      )
        return;
      setMekaInvalidated(true);
      requestMekaRefresh((value) => value + 1);
      setMekaRevisionEpoch((value) => value + 1);
    },
  });
  const mekaBranchWritable =
    canWrite &&
    !mekaExecution.blocksWrite &&
    !mekaWriteUnknown &&
    mekaFreshRead &&
    mekaFreshRevert() &&
    selected?.kind === 'git' &&
    current?.scanState === 'ok' &&
    current.total === 0 &&
    !current.truncated &&
    !current.coverage;
  const mekaRevision = useMekaVcsRevision({
    scope: JSON.stringify([targetKey, mekaRevisionEpoch]),
    executionScope: targetKey,
    repositoryId,
    repositoryKind,
    repositoryLabel: selected && mekaVcsRepositoryLabel(selected, repos),
    enabled: enabled && mekaForeground && mekaCatalogueActivation.current === activation.current,
    canRead:
      (!!mekaAttempt || !mekaCanReadRepository) &&
      !mekaReading &&
      !busy &&
      selected?.available === true,
    canSwitch: mekaBranchWritable,
    operations: mekaRevisionOperations,
    confirm: canWrite ? writeAccess?.confirm : undefined,
    branchAuthorized: canWrite,
    isCurrent: mekaCurrentScope,
    ownerCurrent: () => isDataOwnerGenerationCurrent(mekaCurrentOwner),
    acquireWrite: () => {
      if (
        !mekaBranchWritable ||
        locked.current ||
        mekaPendingRead.current ||
        mekaActiveRead.current ||
        !mekaCurrentScope() ||
        mekaVcsWriteBlocked(mekaWriteScope, repositoryId)
      )
        return;
      locked.current = true;
      setBusy(true);
      return () => {
        locked.current = false;
        if (mounted.current) setBusy(false);
      };
    },
    blockWrite: (id) => {
      if (isDataOwnerGenerationCurrent(mekaCurrentOwner)) blockMekaVcsWrite(mekaWriteScope, id);
    },
    afterWrite: (id) => {
      if (!mekaCurrentScope() || id !== repositoryId) return;
      setMekaInvalidated(true);
      requestMekaRefresh((value) => value + 1);
      setMekaRevisionEpoch((value) => value + 1);
    },
  });
  mekaBranchRunning.current = mekaRevision.branchRunning;
  const mekaSyncWritable =
    mekaRepositoryWritable &&
    !mekaRevision.readBusy &&
    !mekaRevision.branchRunning &&
    !mekaExecution.busy;
  /**
   * 单仓同步（获取 / 拉取 / 推送）也走统一执行窗口：用户要求「点拉取就能看到执行过程与日志」，
   * 不再只发一条 toast。任务本身仍由 main 轮询 PSB 终态（预算 320s），窗口只呈现阶段与终态。
   */
  const mekaSyncTaskScope = JSON.stringify(['repository-sync', targetKey, repositoryId ?? '']);
  const mekaSyncTaskOptions = {
    presentation: 'dialog' as const,
    visible: (enabled ?? true) && canWrite,
    autoCloseOnSuccess: false,
    cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
    restoreFocusTarget: () => document.activeElement as HTMLElement | null,
  };
  const mekaPullTask = useMekaExecutionTask({
    ...mekaSyncTaskOptions,
    scopeKey: JSON.stringify(['pull', mekaSyncTaskScope]),
    title: t('mekaWorkspaceVcs.pull'),
  });
  /**
   * 选中文件的差异（只读）：面板宽 ≥720px 且当前仓库有完整快照时才请求。
   *
   * - 150ms 去抖：方向键/连续点击只取最后一个文件；
   * - key 含 `scannedAt`：刷新或写操作后旧差异自然失效并重取；
   * - 缓存 + in-flight 去重：同一文件在同一快照上重复选中不重复打 IPC；
   * - 宽度不足 / 切到历史 / 选中目录时不请求，也不渲染右栏。
   */
  const mekaShowDiff =
    mekaDiffSupported &&
    mekaWide &&
    !!mekaReadFileDiff &&
    !mekaRevision.showingHistory &&
    !mekaInvalidated &&
    !!selected &&
    current?.scanState === 'ok' &&
    !!mekaSelectedChange &&
    mekaSelectedChange.kind !== 'dir';
  const mekaDiffKey = JSON.stringify([selected?.id, mekaSelectedPath, current?.scannedAt]);
  useEffect(() => {
    if (
      !mekaShowDiff ||
      !mekaReadFileDiff ||
      !selected ||
      mekaSelectedPath === undefined ||
      !current?.scannedAt
    ) {
      setMekaDiff(undefined);
      return;
    }
    const repositoryId = selected.id;
    const path = mekaSelectedPath;
    const scanKey = JSON.stringify([repositoryId, path, current.scannedAt]);
    const cached = mekaDiffCache.current.get(scanKey);
    if (cached?.kind === 'fileDiff') {
      setMekaDiff({ key: scanKey, state: { kind: 'ready', diff: cached.diff } });
      return;
    }
    const sequence = ++mekaDiffSequence.current;
    let live = true;
    setMekaDiff({ key: scanKey, state: { kind: 'loading' } });
    const timer = window.setTimeout(() => {
      let pending = mekaDiffInFlight.current.get(scanKey);
      if (!pending) {
        pending = mekaReadFileDiff(repositoryId, path);
        mekaDiffInFlight.current.set(scanKey, pending);
        void pending.finally(() => {
          if (mekaDiffInFlight.current.get(scanKey) === pending)
            mekaDiffInFlight.current.delete(scanKey);
        });
      }
      void pending
        .then((result) => {
          if (!live || mekaDiffSequence.current !== sequence) return;
          if (result.kind === 'fileDiff') {
            if (mekaDiffCache.current.size >= 32) {
              const oldest = mekaDiffCache.current.keys().next().value;
              if (oldest !== undefined) mekaDiffCache.current.delete(oldest);
            }
            mekaDiffCache.current.set(scanKey, result);
            setMekaDiff({ key: scanKey, state: { kind: 'ready', diff: result.diff } });
            return;
          }
          const message =
            result.kind === 'unavailable' ||
            result.kind === 'mekaReadTimeout' ||
            result.kind === 'mekaReadUnsupported'
              ? 'mekaWorkspaceVcs.diffUnavailable'
              : 'mekaWorkspaceVcs.diffError';
          setMekaDiff({ key: scanKey, state: { kind: 'error', message } });
        })
        .catch(() => {
          if (live && mekaDiffSequence.current === sequence) {
            setMekaDiff({
              key: scanKey,
              state: { kind: 'error', message: 'mekaWorkspaceVcs.diffError' },
            });
          }
        });
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [mekaShowDiff, mekaReadFileDiff, selected, mekaSelectedPath, current?.scannedAt]);
  /**
   * 选中仓库的定期保鲜：成功后 **30s** 再读一次；临时失败按 **60/120s** 退避。
   *
   * 只在窗口前台可见、在线、没有在途读/写/分支/执行时排计时器；切仓 / 隐藏 / 失焦 / 离线时
   * 依赖变化会清掉计时器，恢复后 read 效果依赖 `mekaForeground` 立即补读一次。
   * 计时器触发时再核一次前台条件（窗口可能在 30s 内失焦）。
   */
  useEffect(() => {
    if (
      !enabled ||
      !mekaReadRepository ||
      !mekaForeground ||
      !mekaCanReadRepository ||
      busy ||
      mekaReading ||
      mekaRevision.branchRunning ||
      mekaExecution.busy ||
      !mekaAttempt ||
      mekaAttempt.kind === 'mekaReadUnsupported'
    )
      return;
    const delay =
      mekaAttempt.kind === 'repository'
        ? MEKA_VCS_REFRESH_DELAYS[0]
        : MEKA_VCS_REFRESH_DELAYS[
            Math.min(mekaAttempt.failures, MEKA_VCS_REFRESH_DELAYS.length - 1)
          ];
    const timer = window.setTimeout(() => {
      if (
        !locked.current &&
        access.current.enabled &&
        isWindowShown() &&
        document.hasFocus() &&
        navigator.onLine
      ) {
        requestMekaRefresh((value) => value + 1);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [
    enabled,
    mekaReadRepository,
    mekaForeground,
    mekaCanReadRepository,
    busy,
    mekaReading,
    mekaAttempt,
    mekaRevision.branchRunning,
    mekaExecution.busy,
  ]);

  async function run(
    action: 'pull' | 'revert',
    targets: readonly MekaVcsRepository[],
    all: boolean,
  ) {
    if (
      mekaRequireTrackedWrites ||
      mekaExecution.available ||
      !writeAccess ||
      !mekaView ||
      !canOperate ||
      locked.current ||
      mekaInvalidated ||
      mekaRevision.readBusy ||
      (mekaReadRepository && mekaPendingRead.current) ||
      targets.length === 0
    )
      return;
    const version = activation.current;
    const owner = getDataOwnerGeneration();
    const inScope = () =>
      visible() &&
      activation.current === version &&
      mekaSelectedRepository.current === repositoryId &&
      isDataOwnerGenerationCurrent(owner);
    const writable = () => {
      if (
        !inScope() ||
        !access.current.canWrite ||
        mekaVcsWriteBlocked(mekaWriteScope, repositoryId)
      )
        return false;
      if (action === 'revert' && !mekaFreshRevert()) {
        refresh = true;
        return false;
      }
      return true;
    };
    function notify(repo: MekaVcsRepository, status: MekaVcsOutcome, result?: MekaVcsResult) {
      if (!inScope() || (status === 'stale' && mekaReadRepository)) return;
      const fallback =
        status === 'accepted'
          ? t('mekaWorkspaceVcs.resultAccepted')
          : t('mekaWorkspaceVcs.' + status);
      const message = result
        ? mekaVcsTerminalMessage(mekaVcsRepositoryLabel(repo, repos), result, fallback, (count) =>
            t('mekaWorkspaceVcs.affected', { count }),
          )
        : mekaVcsRepositoryLabel(repo, repos) + ': ' + fallback;
      if (status === 'unknown' || status === 'rejected') toast.warning(message);
      else toast.info(message);
    }
    if (!inScope() || !access.current.canWrite) return;
    locked.current = true;
    setBusy(true);
    let refresh = false;
    let freeze = false;
    try {
      const plan: {
        repo: MekaVcsRepository;
        snapshot?: MekaVcsSnapshot;
        proofId?: string;
        skip?: MekaVcsOutcome;
      }[] = [];
      let previewCount = 0;
      const previewDeadline = Date.now() + 20_000;
      for (const repo of targets) {
        if (!writable()) return;
        if (action === 'revert' && mekaVcsRevertBlocked(repo, mekaView)) {
          plan.push({ repo, skip: repo.kind === 'git' ? 'gitRevertUnavailable' : 'unsupported' });
        } else if (!repo.available || !snapshots.get(repo.id)?.scannedAt) {
          plan.push({ repo, skip: 'unsupported' });
        } else if (action === 'pull') {
          plan.push({ repo });
        } else {
          const repositorySnapshot = snapshots.get(repo.id);
          const snapshot = repositorySnapshot
            ? mekaVcsRevertSnapshot(mekaVcsRepositoryView(mekaView, repositorySnapshot), repo.id)
            : null;
          const clean =
            repositorySnapshot &&
            !repositorySnapshot.coverage &&
            !repositorySnapshot.truncated &&
            repositorySnapshot.total === 0;
          if (!snapshot || previewCount >= 4 || Date.now() >= previewDeadline) {
            plan.push({ repo, skip: clean ? 'clean' : 'unsupported' });
            continue;
          }
          previewCount += 1;
          const receipt = await writeAccess
            .run({ repositoryId: repo.id, action: 'prepareRevert', snapshot })
            .catch(() => ({ kind: 'unavailable' as const }));
          if (receipt.kind === 'stale') refresh = true;
          plan.push(
            receipt.kind === 'prepared'
              ? { repo, snapshot, proofId: receipt.proofId }
              : {
                  repo,
                  skip:
                    receipt.kind === 'stale'
                      ? 'stale'
                      : receipt.kind === 'rejected'
                        ? 'rejected'
                        : 'gitRevertUnavailable',
                },
          );
        }
      }
      if (!writable()) return;
      if (plan.some((entry) => !entry.skip) && (all || action === 'revert')) {
        const accepted = await writeAccess.confirm({
          title: t(
            action === 'revert' ? 'mekaWorkspaceVcs.confirmRevert' : 'mekaWorkspaceVcs.confirmPull',
          ),
          description: t(
            action === 'revert' ? 'mekaWorkspaceVcs.revertWarning' : 'mekaWorkspaceVcs.pullWarning',
          ),
          confirmText: t(action === 'revert' ? 'mekaWorkspaceVcs.revert' : 'mekaWorkspaceVcs.pull'),
          confirmVariant: action === 'revert' ? 'destructive' : 'default',
          describeContent: true,
          content: (
            <ul className="max-h-64 space-y-2 overflow-auto text-13">
              {plan.map(({ repo, skip, snapshot }) => (
                <li key={repo.id} className="break-all">
                  <strong>{repo.label}</strong> {skip && t('mekaWorkspaceVcs.' + skip)}
                  {snapshot && (
                    <ul className="pl-3">
                      {snapshot.changes.map((change) => (
                        <li key={change.path}>{change.path}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          ),
        });
        if (!accepted || !writable()) return;
      }

      for (const [index, target] of plan.entries()) {
        if (!writable()) break;
        if (target.skip) {
          notify(target.repo, target.skip);
          continue;
        }
        let status: MekaVcsOutcome;
        let result: MekaVcsResult | undefined;
        try {
          result =
            action === 'pull'
              ? await writeAccess.run({ repositoryId: target.repo.id, action: 'pull' })
              : target.snapshot && target.proofId
                ? await writeAccess.run({
                    repositoryId: target.repo.id,
                    action: 'revert',
                    snapshot: target.snapshot,
                    proofId: target.proofId,
                  })
                : { kind: 'stale' as const };
          status = mekaActionOutcome(result);
        } catch {
          status = 'unknown';
        }
        refresh ||= status === 'accepted' || status === 'stale';
        notify(target.repo, status, result);
        if (status === 'unknown') {
          freeze = true;
          if (isDataOwnerGenerationCurrent(owner)) {
            blockMekaVcsWrite(mekaWriteScope, mekaReadRepository ? target.repo.id : undefined);
          }
          for (const remaining of plan.slice(index + 1))
            notify(remaining.repo, remaining.skip ?? 'notSent');
          break;
        }
      }
    } finally {
      locked.current = false;
      if (mounted.current) {
        setBusy(false);
        if (refresh && !freeze && inScope()) {
          if (mekaReadRepository) {
            setMekaInvalidated(true);
            requestMekaRefresh((value) => value + 1);
          } else {
            setMekaInvalidated(true);
          }
        }
      }
    }
  }

  /**
   * 单仓同步：Git 获取 / 拉取 / 推送，P4 只用拉取。
   *
   * 与批量 `run` 分开：这三条不是「清单型写操作」（不需要 preview/proof），但仍必须过
   * 同一道 `canOperate / mekaRepositoryWritable / 占用 / 新鲜度 / 未知回执` 门禁。
   * 推送是外部不可逆动作，确认里列 upstream 与提交数。
   */
  async function runSync(action: 'fetch' | 'pull' | 'push') {
    if (
      !writeAccess ||
      !selected ||
      !mekaRepositoryWritable ||
      !mekaSyncWritable ||
      locked.current ||
      busy ||
      mekaWriteUnknown ||
      !mekaCurrentScope()
    )
      return;
    if (action === 'push') {
      const upstream = mekaUpstream ?? 'origin';
      const confirmed = await writeAccess.confirm({
        title: t('mekaWorkspaceVcs.confirmPush'),
        description:
          mekaAhead === null
            ? t('mekaWorkspaceVcs.pushWarningUnknown', { upstream })
            : t('mekaWorkspaceVcs.pushWarning', { upstream, count: mekaAhead }),
        confirmText: t('mekaWorkspaceVcs.push'),
        confirmVariant: 'default',
      });
      if (!confirmed || !mekaCurrentScope()) return;
    }
    const version = activation.current;
    const owner = getDataOwnerGeneration();
    const inScope = () =>
      visible() &&
      activation.current === version &&
      mekaSelectedRepository.current === selected.id &&
      isDataOwnerGenerationCurrent(owner);
    locked.current = true;
    setBusy(true);
    try {
      const label = mekaVcsRepositoryLabel(selected, repos) || selected.id;
      let result: MekaVcsResult | undefined;
      let started = false;
      const executeWrite = () =>
        action === 'push'
          ? writeAccess.run({ repositoryId: selected.id, action: 'push', confirm: true })
          : writeAccess.run({ repositoryId: selected.id, action });
      if (action === 'pull') {
        await mekaPullTask.trigger(async ({ report }) => {
          started = true;
          const running = t('mekaWorkspaceVcs.execution.state.running');
          report({
            rows: [{ id: selected.id, stage: label, status: running }],
            log: `${label} · ${running}`,
          });
          const written = await executeWrite();
          result = written;
          const writtenStatus = mekaActionOutcome(written);
          const executionState: 'succeeded' | 'failed' | 'unknown' =
            writtenStatus === 'accepted' || writtenStatus === 'stale'
              ? 'succeeded'
              : writtenStatus === 'rejected'
                ? 'failed'
                : 'unknown';
          const terminal = t('mekaWorkspaceVcs.execution.state.' + executionState);
          const terminalMessage = mekaVcsTerminalMessage(label, written, terminal, (count) =>
            t('mekaWorkspaceVcs.affected', { count }),
          );
          report({
            rows: [{ id: selected.id, stage: label, status: terminal, message: terminalMessage }],
            log: terminalMessage,
          });
          return { outcome: executionState, message: terminalMessage };
        });
      } else {
        started = true;
        result = await executeWrite();
      }
      if (!started) return;
      if (!result) {
        if (inScope()) {
          blockMekaVcsWrite(mekaWriteScope, selected.id);
          toast.warning(label + ': ' + t('mekaWorkspaceVcs.unknown'));
        }
        return;
      }
      const status = mekaActionOutcome(result);
      if (!inScope()) return;
      const fallback =
        status === 'accepted'
          ? t('mekaWorkspaceVcs.resultAccepted')
          : t('mekaWorkspaceVcs.' + status);
      const message = mekaVcsTerminalMessage(label, result, fallback, (count) =>
        t('mekaWorkspaceVcs.affected', { count }),
      );
      if (status === 'unknown' || status === 'rejected') {
        toast.warning(message);
        if (status === 'unknown') blockMekaVcsWrite(mekaWriteScope, selected.id);
      } else {
        toast.info(message);
      }
      if (status === 'accepted' || status === 'stale') {
        // 拉取成功后先本地把 behind 清掉，按钮立即从「拉取（75）」变回「拉取」；
        // 后台 refresh 再用 PSB 的新快照校正文件列表与 ahead/behind。
        if (action === 'pull') {
          setMekaDetail((previous) => {
            if (
              !previous ||
              previous.repositoryId !== selected.id ||
              previous.result.kind !== 'repository'
            )
              return previous;
            return {
              ...previous,
              requestedAt: performance.now(),
              result: {
                ...previous.result,
                snapshot: { ...previous.result.snapshot, behind: 0 },
              },
            };
          });
        }
        setMekaInvalidated(true);
        requestMekaRefresh((value) => value + 1);
      }
    } catch {
      if (inScope()) {
        // 写可能已发出、结果未知：与 status==='unknown' 一样暂停该仓库写入，避免重试重放。
        blockMekaVcsWrite(mekaWriteScope, selected.id);
        toast.warning(
          mekaVcsRepositoryLabel(selected, repos) + ': ' + t('mekaWorkspaceVcs.unknown'),
        );
      }
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const mekaDetailLoading =
    readState === 'ready' &&
    !!mekaReadRepository &&
    mekaCanReadRepository &&
    !mekaDetailResult &&
    !mekaAttempt;
  const mekaDetailUnsupported =
    readState === 'ready' &&
    !!mekaReadRepository &&
    !!selected &&
    (mekaCatalogue?.singleRepositorySnapshot === false ||
      (selected.kind === 'p4' && !mekaP4OpenedOnly) ||
      mekaAttempt?.kind === 'mekaReadUnsupported');
  const mekaReadTimeout =
    readState === 'mekaReadTimeout' || mekaAttempt?.kind === 'mekaReadTimeout';
  const mekaShowingOld =
    !!current &&
    (mekaInvalidated ||
      (!!mekaAttempt && mekaAttempt.kind !== 'repository') ||
      (!!mekaReadRepository && !mekaCanReadRepository));
  const mekaReadMessage =
    readState === 'unavailable' || mekaDetailUnsupported
      ? unavailableLabel
      : mekaReadTimeout
        ? t('mekaWorkspaceVcs.mekaReadTimeout')
        : mekaDetailLoading
          ? t('mekaWorkspaceVcs.loading')
          : readState !== 'ready'
            ? t('mekaWorkspaceVcs.' + readState)
            : current?.scanState === 'ok'
              ? current.truncated
                ? t(
                    current.coverage === 'opened-only'
                      ? 'mekaWorkspaceVcs.mekaP4OpenedTruncated'
                      : 'mekaWorkspaceVcs.truncated',
                    { shown: current.changes.length, count: current.total },
                  )
                : ''
              : t(selected ? 'mekaWorkspaceVcs.failed' : 'mekaWorkspaceVcs.noRepositories');
  const MekaStatusIcon =
    readState === 'loading' || mekaDetailLoading
      ? Spinner
      : readState === 'ready' && !selected
        ? GitBranch
        : Info;
  const mekaStatus = [mekaShowingOld && t('mekaWorkspaceVcs.mekaPreviousChanges'), mekaReadMessage]
    .filter(Boolean)
    .join(' ');
  const mekaWriteStatus = !mekaShowWrites
    ? ''
    : mekaWriteUnknown
      ? t('mekaWorkspaceVcs.mekaWritesPaused')
      : selected && current?.scanState === 'ok' && mekaVcsRevertBlocked(selected, mekaView)
        ? t(
            selected.kind === 'git'
              ? 'mekaWorkspaceVcs.gitRevertUnavailable'
              : 'mekaWorkspaceVcs.unsupported',
          )
        : '';
  const mekaFileActions =
    mekaExecutionActions.includes('restore-file') &&
    !mekaExecution.blocksWrite &&
    repositoryId &&
    current?.scannedAt
      ? {
          canRevert: mekaCanUseRestore,
          revert: (file: MekaVcsSnapshot['changes'][number]) =>
            mekaExecution.restore({
              repositoryId,
              relativePath: file.path,
              snapshot: { scannedAt: current.scannedAt, changes: [file] },
            }),
        }
      : undefined;

  return (
    <section
      aria-label={t('mekaWorkspaceVcs.title')}
      className="flex min-h-0 min-w-0 flex-1 flex-col text-13 text-[var(--text-primary)]"
    >
      {selected && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-[color:var(--border-default)] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
              <SegmentedControl
                aria-label={t('mekaWorkspaceVcs.repositories')}
                value={selected?.id ?? null}
                options={repos.map((repo) => {
                  const name = mekaVcsRepositoryLabel(repo, repos);
                  return {
                    value: repo.id,
                    label: name
                      ? t(repo.kind === 'p4' ? 'mekaWorkspaceVcs.p4' : 'mekaWorkspaceVcs.git', {
                          name,
                        })
                      : repo.kind === 'p4'
                        ? 'P4'
                        : 'Git',
                  };
                })}
                onValueChange={(id) => {
                  if (id === repositoryId) return;
                  mekaSelectedRepository.current = id;
                  setMekaDetail(undefined);
                  setMekaReadAttempt(undefined);
                  setMekaInvalidated(false);
                  setMekaReading(false);
                  setSelectedId(id);
                }}
                disabled={busy}
              />
            </div>
            {mekaShowWrites && !mekaReadRepository && (
              <div className="ms-auto flex shrink-0 gap-1">
                <Button
                  size="sm"
                  compact
                  variant="secondary"
                  disabled={!canOperate || mekaInvalidated}
                  onClick={() => void run('pull', repos, true)}
                >
                  {t('mekaWorkspaceVcs.pullAll')}
                </Button>
                <Button
                  size="sm"
                  compact
                  variant="secondary"
                  disabled={!canOperate || mekaInvalidated || !view?.filesSupported}
                  onClick={() => void run('revert', repos, true)}
                >
                  {t('mekaWorkspaceVcs.revertAll')}
                </Button>
              </div>
            )}
            {mekaShowSyncWrites && selected.kind === 'git' && (
              <div className="ms-auto flex shrink-0 gap-1">
                {mekaSyncActions?.includes('fetch') && (
                  <Button
                    size="sm"
                    compact
                    variant="secondary"
                    disabled={!mekaSyncWritable}
                    onClick={() => void runSync('fetch')}
                  >
                    {t('mekaWorkspaceVcs.fetch')}
                  </Button>
                )}
                {mekaSyncActions?.includes('pull') && (
                  <Button
                    size="sm"
                    compact
                    variant="secondary"
                    disabled={!mekaSyncWritable}
                    onClick={() => void runSync('pull')}
                  >
                    {mekaPullLabel}
                  </Button>
                )}
                {mekaSyncActions?.includes('push') && (
                  <Button
                    size="sm"
                    compact
                    variant="secondary"
                    disabled={!mekaSyncWritable}
                    onClick={() => void runSync('push')}
                  >
                    {mekaPushLabel}
                  </Button>
                )}
              </div>
            )}
            {mekaShowSyncWrites && selected.kind === 'p4' && (
              <div className="ms-auto flex shrink-0 gap-1">
                {mekaSyncActions?.includes('pull') && (
                  <Button
                    size="sm"
                    compact
                    variant="secondary"
                    disabled={!mekaSyncWritable}
                    onClick={() => void runSync('pull')}
                  >
                    {mekaPullLabel}
                  </Button>
                )}
                {mekaNarrow ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        compact
                        variant="secondary"
                        aria-label={t('mekaWorkspaceVcs.revert')}
                        title={t('mekaWorkspaceVcs.revert')}
                        disabled={
                          !mekaSyncWritable ||
                          !mekaFreshRevert() ||
                          !current ||
                          !mekaVcsRevertSnapshot(current, selected.id)
                        }
                      >
                        <Ellipsis size={14} aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        variant="danger"
                        disabled={
                          !mekaSyncWritable ||
                          !mekaFreshRevert() ||
                          !current ||
                          !mekaVcsRevertSnapshot(current, selected.id)
                        }
                        onSelect={() => void run('revert', [selected], false)}
                      >
                        {t('mekaWorkspaceVcs.revert')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Button
                    size="sm"
                    compact
                    variant="secondary"
                    disabled={
                      !mekaSyncWritable ||
                      !mekaFreshRevert() ||
                      !current ||
                      !mekaVcsRevertSnapshot(current, selected.id)
                    }
                    onClick={() => void run('revert', [selected], false)}
                  >
                    {t('mekaWorkspaceVcs.revert')}
                  </Button>
                )}
              </div>
            )}
            {mekaShowWrites && !mekaShowSyncWrites && (
              <div className="ms-auto flex shrink-0 gap-1">
                <Button
                  size="sm"
                  compact
                  variant="secondary"
                  disabled={!mekaRepositoryWritable || mekaRevision.readBusy}
                  onClick={() => void run('pull', [selected], false)}
                >
                  {t('mekaWorkspaceVcs.pull')}
                </Button>
                <Button
                  size="sm"
                  compact
                  variant="secondary"
                  disabled={
                    !mekaRepositoryWritable ||
                    mekaRevision.readBusy ||
                    !mekaFreshRevert() ||
                    !current ||
                    !mekaVcsRevertSnapshot(current, selected.id)
                  }
                  onClick={() => void run('revert', [selected], false)}
                >
                  {t('mekaWorkspaceVcs.revert')}
                </Button>
              </div>
            )}
            {mekaExecution.toolbar}
          </div>
          {mekaRevision.header}
        </div>
      )}
      {(mekaReadOnly || mekaStatus || mekaWriteStatus || !!mekaScopeNotes?.length) && (
        <div className="min-w-0 shrink-0 space-y-1 px-3 pb-1 pt-2">
          {mekaReadOnly && (
            <p className="flex items-start gap-1.5 text-12 leading-relaxed text-[var(--text-secondary)]">
              <LockKeyhole size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{mekaReadOnly}</span>
            </p>
          )}
          {(mekaStatus || mekaWriteStatus) && (
            <div className="flex min-w-0 items-center gap-2 leading-4">
              {mekaStatus && (
                <p
                  role="status"
                  title={mekaStatus}
                  className="flex min-w-0 items-center gap-2 text-[var(--text-primary)]"
                >
                  <MekaStatusIcon
                    size={15}
                    aria-hidden="true"
                    className="shrink-0 text-[var(--text-secondary)]"
                  />
                  <span className="min-w-0 truncate">{mekaStatus}</span>
                </p>
              )}
              {mekaWriteStatus && (
                <p
                  title={mekaWriteStatus}
                  className="ms-auto min-w-0 truncate text-12 leading-4 text-[var(--text-secondary)]"
                >
                  {mekaWriteStatus}
                </p>
              )}
            </div>
          )}
          {mekaScopeNotes?.length ? (
            <ul className="space-y-1 text-12 leading-relaxed text-[var(--text-secondary)]">
              {mekaScopeNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      <div ref={mekaContentRef} className="flex min-h-0 min-w-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-2">
          {!mekaRevision.showingHistory && current?.scanState === 'ok' ? (
            <div className="mb-1 flex items-center justify-end">
              <SegmentedControl
                aria-label={t('mekaWorkspaceVcs.changeView')}
                value={mekaChangeMode}
                options={[
                  { value: 'tree', label: t('mekaWorkspaceVcs.tree') },
                  { value: 'flat', label: t('mekaWorkspaceVcs.flat') },
                ]}
                onValueChange={(mode) => setMekaChangeMode(mode as MekaVcsChangeListMode)}
              />
            </div>
          ) : null}
          <div
            id={mekaRevision.changesPanelId}
            role={mekaRevision.changesPanelId ? 'tabpanel' : undefined}
            aria-label={
              mekaRevision.changesPanelId ? t('mekaWorkspaceVcs.revision.changes') : undefined
            }
            hidden={mekaRevision.showingHistory}
          >
            {current?.scanState === 'ok' && (
              <MekaVcsChangeTree
                key={repositoryId}
                changes={current.changes}
                fileActions={mekaFileActions}
                mode={mekaChangeMode}
                onSelectFile={(file) => {
                  setMekaSelectedPath(file?.path);
                  setMekaDiff(undefined);
                }}
              />
            )}
          </div>
          {mekaRevision.history}
        </div>
        {mekaShowDiff && mekaSelectedPath ? (
          <MekaVcsDiffPane
            path={mekaSelectedPath}
            state={mekaDiff?.key === mekaDiffKey ? mekaDiff.state : { kind: 'loading' }}
            onClose={() => {
              setMekaSelectedPath(undefined);
              setMekaDiff(undefined);
              mekaDiffSequence.current += 1;
            }}
          />
        ) : null}
      </div>
      {mekaPullTask.dialog}
      {mekaExecution.dialog}
      {mekaRevision.branchDialog}
    </section>
  );
}

function mekaActionOutcome(result: MekaVcsResult): MekaVcsOutcome {
  switch (result.kind) {
    case 'accepted':
      // 防御：main 若把用户级失败投影成 accepted + errorZh，按失败呈现。
      return result.errorZh ? 'rejected' : 'accepted';
    case 'stale':
    case 'rejected':
    case 'gitRevertUnavailable':
      return result.kind;
    default:
      return 'unknown';
  }
}

/**
 * PSB 202 终态可能带用户级结果：`resultZh`（成功说明）、`errorZh`（失败原因）、
 * `affected`（影响数）。main/shared 以可选字段加入；这里按记录读取，旧端没有就保持 undefined。
 */
function mekaVcsTerminalMessage(
  label: string,
  result: MekaVcsResult,
  fallback: string,
  affectedText: (count: number) => string,
): string {
  if (result.kind !== 'accepted' && result.kind !== 'rejected') {
    return label + ': ' + fallback;
  }
  const message = result.errorZh || result.resultZh || fallback;
  return (
    label +
    ': ' +
    (result.affected !== undefined ? `${message} · ${affectedText(result.affected)}` : message)
  );
}
