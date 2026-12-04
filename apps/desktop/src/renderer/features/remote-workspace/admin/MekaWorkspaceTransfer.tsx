import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { cn } from '@/lib/utils';
import type {
  MekaWorkspaceTransferRecipient,
  MekaWorkspaceTransferRequest,
  MekaWorkspaceTransferSnapshot,
  PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { psbAdminContextCanOperate } from '../../../../shared/psb-workspace-admin';
import { tryGetPsbRemoteBridge } from '../bridge';
import { useMekaExecutionTask } from '../operations/useMekaExecutionTask';

export interface MekaWorkspaceTransferProps {
  readonly context: PsbWorkspaceAdminContext;
  readonly onRefresh: () => void | Promise<void>;
}

export function MekaWorkspaceTransfer(props: MekaWorkspaceTransferProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const [source, setSource] = useState({ context: props.context, owner });
  if (source.context !== props.context) setSource({ context: props.context, owner });
  else if (source.owner !== owner) return null;
  return <MekaWorkspaceTransferControl
    key={JSON.stringify([props.context.workspaceId, owner.dataOwnerId, owner.generation])} {...props} />;
}

function mekaSameOccupancy(left: MekaWorkspaceTransferSnapshot | undefined, right: MekaWorkspaceTransferSnapshot) {
  return left?.expectedPersonId === right.expectedPersonId && left.expectedOccupiedAt === right.expectedOccupiedAt;
}

function MekaWorkspaceTransferControl({ context, onRefresh }: MekaWorkspaceTransferProps) {
  const { t } = useTranslation();
  const bridge = tryGetPsbRemoteBridge();
  const available = context.occupancy.byMe && psbAdminContextCanOperate(context)
    ? context.occupancy.mekaTransferSnapshot
    : undefined;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [recipients, setRecipients] = useState<readonly MekaWorkspaceTransferRecipient[] | null>(null);
  const [selected, setSelected] = useState<MekaWorkspaceTransferRecipient | null>(null);
  const [active, setActive] = useState(-1);
  const [expanded, setExpanded] = useState(true);
  const [receipt, setReceipt] = useState<'loading' | 'ready' | 'loadError' | 'changed' | 'pending'>('loading');
  const attempt = useRef<{ snapshot: MekaWorkspaceTransferSnapshot; owner: ReturnType<typeof getDataOwnerGeneration> } | null>(null);
  const mekaPendingSnapshot = useRef<MekaWorkspaceTransferSnapshot | null>(null);
  const [mekaHasPendingExecution, setMekaHasPendingExecution] = useState(false);
  /**
   * busy 的转移不能只报错：用执行窗口内的内联二次确认走 PSB 的原子强制转移。
   * 不能用全局 confirm：它会落在 z-10001 执行窗口下面，键盘/焦点也不可控。
   */
  const [forcePrompt, setForcePrompt] = useState<{
    readonly request: MekaWorkspaceTransferRequest;
    readonly snapshot: MekaWorkspaceTransferSnapshot;
    readonly owner: ReturnType<typeof getDataOwnerGeneration>;
    readonly recipientName: string;
  } | null>(null);
  const forceInFlight = useRef(false);
  const forceConfirmButton = useRef<HTMLButtonElement>(null);
  const triggerButton = useRef<HTMLButtonElement>(null);
  const mekaHandoff = useRef(false);
  const latest = useRef<{ available: typeof available; onRefresh: typeof onRefresh } | null>(null);
  const supported = Boolean(bridge?.adminMekaTransferRecipients && bridge.adminMekaTransferOccupancy);
  const mekaReconcileTask = useMekaExecutionTask({
    scopeKey: supported ? context.workspaceId : null,
    presentation: 'silent',
    title: t('mekaWorkspaceTransfer.refresh'),
  });
  const details = forcePrompt ? (
    <div role="alertdialog" aria-label={t('mekaWorkspaceTransfer.forceTitle')}
      className="mt-3 rounded-lg border border-[var(--confirm-border)] bg-[var(--confirm-bg)] p-3 outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!forceInFlight.current) setForcePrompt(null);
      }}>
      <p className="text-13 font-medium text-[var(--confirm-title)]">
        {t('mekaWorkspaceTransfer.forceTitle')}
      </p>
      <p className="mt-1 text-13 text-[var(--text-secondary)]">
        {t('mekaWorkspaceTransfer.forceDescription', { name: forcePrompt.recipientName })}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="secondary" disabled={forceInFlight.current}
          onClick={() => setForcePrompt(null)}>
          {t('mekaWorkspaceTransfer.cancel')}
        </Button>
        <Button ref={forceConfirmButton} size="sm" tone="danger" disabled={forceInFlight.current}
          onClick={confirmForce}>
          {t('mekaWorkspaceTransfer.forceConfirm')}
        </Button>
      </div>
    </div>
  ) : mekaHasPendingExecution ? (
    <Button className="mt-3" size="sm" variant="secondary" loading={mekaReconcileTask.busy}
      onClick={() => reconcilePendingTransfer(false)}>
      {t('mekaWorkspaceTransfer.refresh')}
    </Button>
  ) : undefined;
  const task = useMekaExecutionTask({
    scopeKey: supported ? context.workspaceId : null,
    presentation: 'dialog',
    title: t('mekaWorkspaceTransfer.title'),
    autoCloseOnSuccess: true,
    cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
    details,
    restoreFocusTarget: () => triggerButton.current,
  });
  useLayoutEffect(() => {
    latest.current = { available, onRefresh };
    return () => { latest.current = null; };
  }, [available, onRefresh]);
  useLayoutEffect(() => () => { attempt.current = null; }, []);
  useEffect(() => {
    if (forcePrompt) forceConfirmButton.current?.focus();
  }, [forcePrompt]);
  useEffect(() => {
    if (!forcePrompt) return;
    /**
     * 执行窗口的 Radix DismissableLayer 在 `document` 的 capture 阶段处理 Escape，
     * 内联确认区的普通冒泡 stopPropagation 拦不住（会把整个执行窗口关掉）。
     * 在 `window` capture 更早一步拦下，只取消强制确认，不关闭执行窗口。
     */
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const alert = forceConfirmButton.current?.closest('[role="alertdialog"]');
      if (!alert || !(event.target instanceof Node) || !alert.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!forceInFlight.current) setForcePrompt(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [forcePrompt]);
  const filter = query.trim().toLocaleLowerCase();
  const matches = recipients?.filter((recipient) =>
    recipient.name.toLocaleLowerCase().includes(filter) || recipient.personId.includes(filter)) ?? [];
  const listOpen = expanded && selected === null && matches.length > 0;

  function changeOpen(next: boolean) {
    if (!next) {
      attempt.current = null;
      setOpen(false);
      return;
    }
    if (!available || !bridge?.adminMekaTransferRecipients || !bridge.adminMekaTransferOccupancy) return;
    const current = { snapshot: { ...available }, owner: getDataOwnerGeneration() };
    mekaHandoff.current = false;
    attempt.current = current;
    setQuery('');
    setSelected(null);
    setActive(-1);
    setExpanded(true);
    setRecipients(null);
    setReceipt('loading');
    setForcePrompt(null);
    setOpen(true);
    void bridge.adminMekaTransferRecipients({ workspaceId: context.workspaceId }).then(
      (items) => {
        if (attempt.current !== current || !isDataOwnerGenerationCurrent(current.owner)) return;
        if ('kind' in items) {
          setReceipt(items.kind === 'pending' ? 'pending' : 'loadError');
          return;
        }
        if (mekaPendingSnapshot.current && mekaSameOccupancy(current.snapshot, mekaPendingSnapshot.current)) {
          setReceipt('pending');
          return;
        }
        setRecipients(items);
        setReceipt('ready');
      },
      () => {
        if (attempt.current === current && isDataOwnerGenerationCurrent(current.owner)) setReceipt('loadError');
      },
    );
  }

  function select(recipient: MekaWorkspaceTransferRecipient) {
    setSelected(recipient);
    setQuery(recipient.name);
    setActive(-1);
    setExpanded(false);
  }

  function mekaRefresh(owner: ReturnType<typeof getDataOwnerGeneration>) {
    return Promise.resolve().then(() => {
      if (isDataOwnerGenerationCurrent(owner)) return latest.current?.onRefresh();
    }).catch(() => undefined);
  }

  function reconcilePendingTransfer(fromPicker: boolean) {
    const review = bridge?.adminMekaTransferRecipients;
    if (!review || !bridge || (fromPicker ? receipt !== 'pending' : !mekaPendingSnapshot.current)) return;
    const owner = getDataOwnerGeneration();
    const originalAttempt = attempt.current;
    void mekaReconcileTask.trigger(async () => {
      if (!isDataOwnerGenerationCurrent(owner) || !latest.current ||
          (fromPicker && attempt.current !== originalAttempt)) return { outcome: 'cancelled' };
      const result = await review.call(bridge, {
        workspaceId: context.workspaceId,
        mekaReconcile: true,
      }).catch(() => null);
      if (!isDataOwnerGenerationCurrent(owner) || !latest.current ||
          (fromPicker && attempt.current !== originalAttempt)) return { outcome: 'cancelled' };
      const cleared = result && 'kind' in result && result.kind === 'meka-cleared';
      if (cleared) {
        mekaPendingSnapshot.current = null;
        setMekaHasPendingExecution(false);
        if (fromPicker) changeOpen(false);
      }
      await mekaRefresh(owner);
      return { outcome: cleared ? 'succeeded' : 'unknown' };
    });
  }

  /**
   * task-79 的强制转移可能返回更细的拒绝码（不支持/无权限/释放失败/CAS）。
   * 这里按语义归到用户能行动的四类；未知码仍给通用的「不可用」，不伪装成功。
   */
  function forceFailureKey(reason: string): string {
    if (reason === 'busy' || reason === 'force-in-progress' || reason === 'teardown-failed') {
      return 'forceBusy';
    }
    if (reason === 'release-failed' || reason === 'releaseFailed') return 'forceReleaseFailed';
    if (reason === 'occupancy-changed' || reason === 'changed' || reason === 'cas' || reason === 'stale') {
      return 'forceCas';
    }
    if (reason === 'unsupported') return 'forceUnsupported';
    if (reason === 'forbidden' || reason === 'permission-denied' || reason === 'unauthorized') {
      return 'forceForbidden';
    }
    return reason === 'pending' ? 'pending' : 'unavailable';
  }

  function confirmForce() {
    const prompt = forcePrompt;
    const transfer = bridge?.adminMekaTransferOccupancy;
    if (!prompt || !transfer || forceInFlight.current || task.busy ||
        !isDataOwnerGenerationCurrent(prompt.owner) || !latest.current) return;
    forceInFlight.current = true;
    const pending = task.trigger(async ({ report }) => {
      if (!isDataOwnerGenerationCurrent(prompt.owner) || !latest.current ||
          !mekaSameOccupancy(latest.current.available, prompt.snapshot)) {
        const message = t('mekaWorkspaceTransfer.forceCas');
        report({ log: message });
        void mekaRefresh(prompt.owner);
        return { outcome: 'failed', message };
      }
      const submitting = t('mekaWorkspaceTransfer.forceSubmitting');
      report({ message: submitting, log: submitting });
      // 只调 PSB 的原子强制转移；不在前端先 release，避免「已释放但没转成」的空窗。
      const result = await transfer({ ...prompt.request, force: true }).catch(() => ({ kind: 'pending' as const }));
      if (result.kind === 'transferred') {
        void mekaRefresh(prompt.owner);
        return { outcome: 'succeeded' };
      }
      const reason = result.kind === 'pending' ? 'pending'
        : result.reason === 'occupancy-changed' ? 'changed' : result.reason;
      if (isDataOwnerGenerationCurrent(prompt.owner) && latest.current) {
        if (reason === 'pending') {
          mekaPendingSnapshot.current = prompt.snapshot;
          setMekaHasPendingExecution(true);
        }
        if (reason === 'changed') void mekaRefresh(prompt.owner);
      }
      // 强制转移失败也要如实显示；busy 单独措辞，避免复用普通路径的「先结束远程控制」。
      const message = t('mekaWorkspaceTransfer.' + forceFailureKey(String(reason)));
      report({ log: message });
      return { outcome: reason === 'pending' ? 'unknown' : 'failed', message };
    });
    if (!pending) {
      forceInFlight.current = false;
      return;
    }
    setForcePrompt(null);
    void pending.finally(() => { forceInFlight.current = false; });
  }

  function submit() {
    const current = attempt.current;
    const transfer = bridge?.adminMekaTransferOccupancy;
    if (!current || !selected || task.busy || receipt !== 'ready' ||
        !transfer || !isDataOwnerGenerationCurrent(current.owner)) return;
    if (!mekaSameOccupancy(latest.current?.available, current.snapshot)) {
      setReceipt('changed');
      void mekaRefresh(current.owner);
      return;
    }
    const request = {
      ...current.snapshot,
      workspaceId: context.workspaceId,
      recipientId: selected.personId,
    };
    const pending = task.trigger(async ({ report }) => {
      if (!isDataOwnerGenerationCurrent(current.owner) || !latest.current ||
          !mekaSameOccupancy(latest.current.available, current.snapshot)) {
        const message = t('mekaWorkspaceTransfer.changed');
        report({ log: message });
        void mekaRefresh(current.owner);
        return { outcome: 'failed', message };
      }
      const submitting = t('mekaWorkspaceTransfer.submitting');
      report({ message: submitting, log: submitting });
      const result = await transfer(request).catch(() => ({ kind: 'pending' as const }));
      if (result.kind === 'transferred') {
        void mekaRefresh(current.owner);
        return { outcome: 'succeeded' };
      }
      const reason = result.kind === 'pending' ? 'pending'
        : result.reason === 'occupancy-changed' ? 'changed' : result.reason;
      if (isDataOwnerGenerationCurrent(current.owner) && latest.current) {
        if (reason === 'pending') {
          mekaPendingSnapshot.current = current.snapshot;
          setMekaHasPendingExecution(true);
        }
        if (reason === 'changed') void mekaRefresh(current.owner);
        if (reason === 'busy' && selected) {
          // 普通转移被 busy 挡下：执行窗口内提供原子强制转移的二次确认。
          setForcePrompt({
            request,
            snapshot: current.snapshot,
            owner: current.owner,
            recipientName: selected.name,
          });
        }
      }
      const message = t('mekaWorkspaceTransfer.' + reason);
      report({ log: message });
      return { outcome: reason === 'pending' ? 'unknown' : 'failed', message };
    });
    if (!pending) return;
    mekaHandoff.current = true;
    attempt.current = null;
    setOpen(false);
  }

  const locked = receipt !== 'ready';
  if (!open && !task.dialog && (!available || !supported)) return null;
  return (
    <>
      {available && supported && (
        <Button ref={triggerButton} variant="secondary" size="sm" compact loading={task.busy} allowWhileLoading
          className="[@container(max-width:320px)]:px-1" onClick={() => {
            if (task.busy) {
              void task.trigger(async () => ({ outcome: 'cancelled' }));
              return;
            }
            changeOpen(true);
          }}>
          {t('mekaWorkspaceTransfer.action')}
        </Button>
      )}
      <Dialog.Root open={open && !task.busy} onOpenChange={changeOpen}>
      {open && !task.busy && <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" />
        <Dialog.Content
          className="modal-panel fixed left-1/2 top-1/2 z-[10001] flex max-h-[85vh] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 p-4 outline-none"
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) {
              event.preventDefault();
            } else if (forcePrompt) {
              event.preventDefault();
              if (!forceInFlight.current) setForcePrompt(null);
            } else if (listOpen) {
              event.preventDefault();
              setExpanded(false);
            }
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!mekaHandoff.current) triggerButton.current?.focus();
          }}
        >
          <div className="shrink-0 space-y-1">
            <Dialog.Title className="text-16 font-medium text-[var(--confirm-title)]">
              {t('mekaWorkspaceTransfer.title')}
            </Dialog.Title>
            <Dialog.Description className="text-13 text-[var(--text-secondary)]">
              {t('mekaWorkspaceTransfer.description')}
            </Dialog.Description>
          </div>
          <Input
            role="combobox"
            aria-label={t('mekaWorkspaceTransfer.search')}
            aria-autocomplete="list"
            aria-expanded={listOpen}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen && active >= 0 ? `${listId}-${matches[active]?.personId}` : undefined}
            placeholder={t('mekaWorkspaceTransfer.search')}
            value={query}
            readOnly={locked}
            onChange={(value) => {
              setQuery(value);
              setSelected(null);
              setActive(-1);
              setExpanded(true);
              setReceipt('ready');
            }}
            onKeyDown={(event) => {
              if (locked || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (selected || !matches.length) return;
                event.preventDefault();
                setExpanded(true);
                const next = event.key === 'ArrowDown' ? Math.min(active + 1, matches.length - 1)
                  : active < 0 ? matches.length - 1 : Math.max(active - 1, 0);
                setActive(next);
                document.getElementById(`${listId}-${matches[next]?.personId}`)?.scrollIntoView?.({ block: 'nearest' });
              } else if (event.key === 'Enter' && listOpen && matches[active]) {
                event.preventDefault();
                select(matches[active]);
              }
            }}
          />
          {listOpen && (
            <div id={listId} role="listbox" aria-label={t('mekaWorkspaceTransfer.search')} className="min-h-0 max-h-64 overflow-y-auto">
              {matches.map((recipient, index) => (
                <button
                  key={recipient.personId}
                  id={`${listId}-${recipient.personId}`}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={active === index}
                  className={cn('flex min-h-9 w-full items-center justify-between gap-2 px-2 text-start text-13 text-[var(--text-primary)] hover:bg-[var(--surface-hover)]',
                    active === index && 'bg-[var(--surface-hover)]')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(recipient)}
                >
                  <span className="truncate">{recipient.name}</span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">{recipient.personId}</span>
                </button>
              ))}
            </div>
          )}
          {receipt === 'ready' && matches.length === 0 && !selected && (
            <p role="status" className="text-13 text-[var(--text-secondary)]">{t('mekaWorkspaceTransfer.empty')}</p>
          )}
          {receipt !== 'ready' && (
            <p role="status" className="text-13 text-[var(--text-secondary)]">
              {t(`mekaWorkspaceTransfer.${receipt}`)}
            </p>
          )}
          {selected && (
            <p className="text-13 text-[var(--text-primary)]">
              {t('mekaWorkspaceTransfer.selected', { name: selected.name })} ({selected.personId})
            </p>
          )}
          <div className="flex shrink-0 justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => changeOpen(false)}>
              {t(receipt === 'pending' ? 'mekaWorkspaceTransfer.close' : 'mekaWorkspaceTransfer.cancel')}
            </Button>
            {receipt === 'pending' ? (
              <Button size="sm" loading={mekaReconcileTask.busy} onClick={() => reconcilePendingTransfer(true)}>
                {t('mekaWorkspaceTransfer.refresh')}
              </Button>
            ) : (
              <Button size="sm" disabled={!selected || locked} onClick={() => { void submit(); }}>
                {t('mekaWorkspaceTransfer.confirm')}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>}
      </Dialog.Root>
      {task.dialog}
    </>
  );
}
