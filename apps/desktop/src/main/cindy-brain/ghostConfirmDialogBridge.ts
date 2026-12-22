import { PluginLifecycleInvalidated } from './pluginRetirement.js';
import { randomUUID } from 'node:crypto';

import { GHOST_CONFIRM_ACK_TIMEOUT_MS, GHOST_CONFIRM_TIMEOUT_MS } from '../../shared/ghost.js';

export type GhostConfirmOutcome = 'confirmed' | 'declined' | 'timed-out' | 'interrupted';

export interface GhostConfirmPush {
  requestId: string;
  ghostId: string;
  ghostName: string;
  iconDataUrl?: string;
  title?: string;
  body: string;
  download?: import('../../shared/ghost.js').GhostDownloadConfirmDetails;
  confirmText: string | null;
  cancelText: string | null;
  danger: boolean;
}

export interface GhostConfirmDeliveredTarget {
  id: number;
  dismiss(): void;
  stopAttention?(): void;
  onClosed?(callback: () => void): () => void;
}

export interface GhostConfirmDeliveryResult {
  delivered: boolean;
  targets?: GhostConfirmDeliveredTarget[];
}

export interface GhostConfirmDelivery {
  windowId?: number;
  dismiss?(requestId: string): void;
  onClosed?(callback: () => void): () => void;
}

export interface GhostConfirmDialogBridgeDeps {
  sendToWindow(payload: GhostConfirmPush, targetId?: number): boolean | GhostConfirmDelivery | GhostConfirmDeliveryResult;
  raiseMainWindow?(requestId: string): void;
  ackTimeoutMs?: number;
  timeoutMs?: number;
  now?(): number;
  log?: GhostConfirmWindowLog;
}

export interface GhostConfirmTargetWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  moveTop(): void;
  flashFrame(flag: boolean): void;
}

type GhostConfirmWindowLog = {
  info?: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
};

export interface GhostConfirmWindowCandidates<TWindow extends GhostConfirmTargetWindow> {
  getFocusedWindow(): TWindow | null;
  getMainWindow(): TWindow | null;
  getAllWindows(): TWindow[];
  isHostable(window: TWindow): boolean;
}

export interface GhostConfirmWindowSenderDeps<TWindow extends GhostConfirmTargetWindow>
  extends GhostConfirmWindowCandidates<TWindow> {
  send(window: TWindow, payload: GhostConfirmPush): void;
  deliveryTarget?(window: TWindow, payload: GhostConfirmPush): GhostConfirmDeliveredTarget | undefined;
  windowId?(window: TWindow): number;
  log?: GhostConfirmWindowLog;
}

type GhostConfirmDeliveryLogContext = {
  requestId?: string;
  ghostId?: string;
};

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readWindowState<TWindow extends GhostConfirmTargetWindow, T>(
  window: TWindow,
  read: (window: TWindow) => T,
): T | null {
  try {
    return read(window);
  } catch {
    return null;
  }
}

export function revealGhostConfirmWindow(
  window: GhostConfirmTargetWindow,
  context: GhostConfirmDeliveryLogContext,
  log?: GhostConfirmWindowLog,
): void {
  const attempt = (action: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      log?.warn(`ghost confirm: failed to ${action}; delivering anyway`, {
        ...context,
        err: describeError(error),
      });
    }
  };
  attempt('restore minimized host window', () => {
    if (window.isMinimized()) window.restore();
  });
  if (readWindowState(window, (win) => win.isFocused()) === true) return;
  attempt('show host window', () => {
    window.show();
  });
  attempt('focus host window', () => {
    window.focus();
  });
  attempt('raise host window above other windows', () => {
    window.moveTop();
  });
  attempt('flash the host window', () => {
    window.flashFrame(true);
  });
}

function isUsableCandidate<TWindow extends GhostConfirmTargetWindow>(
  window: TWindow | null,
  candidates: Pick<GhostConfirmWindowCandidates<TWindow>, 'isHostable'>,
): window is TWindow {
  return Boolean(window && !window.isDestroyed() && candidates.isHostable(window));
}

export function selectGhostConfirmWindow<TWindow extends GhostConfirmTargetWindow>(
  candidates: GhostConfirmWindowCandidates<TWindow>,
): TWindow | null {
  const focused = candidates.getFocusedWindow();
  if (isUsableCandidate(focused, candidates)) return focused;
  const main = candidates.getMainWindow();
  if (isUsableCandidate(main, candidates)) return main;
  for (const window of candidates.getAllWindows()) {
    if (isUsableCandidate(window, candidates)) return window;
  }
  return null;
}

function deliverGhostConfirmDialog<TWindow extends GhostConfirmTargetWindow>(
  window: TWindow,
  payload: GhostConfirmPush,
  send: (window: TWindow, payload: GhostConfirmPush) => void,
  log?: GhostConfirmWindowLog,
  deliveryTarget?: (window: TWindow, payload: GhostConfirmPush) => GhostConfirmDeliveredTarget | undefined,
): { delivered: boolean; target?: GhostConfirmDeliveredTarget } {
  try {
    send(window, payload);
  } catch (error) {
    log?.warn('ghost confirm: failed to push the dialog; treated as unavailable', {
      ghostId: payload.ghostId,
      requestId: payload.requestId,
      err: describeError(error),
    });
    return { delivered: false };
  }
  let target: GhostConfirmDeliveredTarget | undefined;
  try {
    target = deliveryTarget?.(window, payload);
  } catch (error) {
    log?.warn('ghost confirm: failed to register the dismiss handle; duplicate dialogs will stay open', {
      ghostId: payload.ghostId,
      requestId: payload.requestId,
      err: describeError(error),
    });
  }
  return target ? { delivered: true, target } : { delivered: true };
}

export function createGhostConfirmWindowSender<TWindow extends GhostConfirmTargetWindow>(
  deps: GhostConfirmWindowSenderDeps<TWindow>,
): (payload: GhostConfirmPush) => GhostConfirmDeliveryResult {
  return (payload) => {
    const windows = deps.getAllWindows().filter((window) => isUsableCandidate(window, deps));
    if (windows.length === 0) {
      deps.log?.warn('ghost confirm: no host window to deliver the dialog', {
        ghostId: payload.ghostId,
        requestId: payload.requestId,
      });
      return { delivered: false };
    }
    const mainWindow = deps.getMainWindow();
    const primary = selectGhostConfirmWindow(deps) ?? windows[0];
    revealGhostConfirmWindow(primary, payload, deps.log);

    const delivered: Array<{ window: TWindow; target?: GhostConfirmDeliveredTarget }> = [];
    for (const window of windows) {
      const { delivered: sent, target } = deliverGhostConfirmDialog(
        window, payload, deps.send, deps.log, deps.deliveryTarget,
      );
      if (sent) delivered.push({ window, target });
    }
    if (delivered.length === 0) return { delivered: false };

    const deliveredSet = new Set(delivered.map((entry) => entry.window));
    const windowId = (window: TWindow): number | null => {
      const target = delivered.find((entry) => entry.window === window)?.target;
      if (target) return target.id;
      try {
        return deps.windowId?.(window) ?? null;
      } catch {
        return null;
      }
    };
    deps.log?.info?.('ghost confirm: delivered', {
      ghostId: payload.ghostId,
      requestId: payload.requestId,
      windowCount: delivered.length,
      primary: windowId(primary),
      windows: windows.map((window) => ({
        id: windowId(window),
        isMain: window === mainWindow,
        visible: readWindowState(window, (win) => win.isVisible()),
        focused: readWindowState(window, (win) => win.isFocused()),
        minimized: readWindowState(window, (win) => win.isMinimized()),
        delivered: deliveredSet.has(window),
      })),
    });
    const targets = delivered
      .map((entry) => entry.target)
      .filter((target): target is GhostConfirmDeliveredTarget => target !== undefined);
    return { delivered: true, ...(targets.length > 0 ? { targets } : {}) };
  };
}

interface PendingConfirmEntry {
  reject: (error: Error) => void;
  ghostId: string;
  windowId?: number;
  dismiss?: (requestId: string) => void;
  stopWatching?: () => void;
  resolve: (outcome: GhostConfirmOutcome) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  ackTimeoutId?: ReturnType<typeof setTimeout>;
  deliveredAt: number;
  ackedWindows: Set<number>;
  ackTimedOut: boolean;
  targets: Map<number, GhostConfirmDeliveredTarget>;
  stopWatchingTargets: Map<number, () => void>;
}

export class GhostConfirmDialogBridge {
  private readonly pending = new Map<string, PendingConfirmEntry>();

  constructor(private readonly deps: GhostConfirmDialogBridgeDeps) {}

  async request(params: Omit<GhostConfirmPush, 'requestId'>, targetId?: number, signal?: AbortSignal): Promise<boolean> {
    return (await this.requestOutcome(params, targetId, signal)) === 'confirmed';
  }

  requestOutcome(params: Omit<GhostConfirmPush, 'requestId'>, targetId?: number, signal?: AbortSignal): Promise<GhostConfirmOutcome> {
    if (signal?.aborted) return Promise.resolve('interrupted');
    const requestId = randomUUID();
    const payload: GhostConfirmPush = { requestId, ...params };
    return new Promise<GhostConfirmOutcome>((resolve, reject) => {
      let outcome: boolean | GhostConfirmDelivery | GhostConfirmDeliveryResult;
      try {
        outcome = this.deps.sendToWindow(payload, targetId);
      } catch (error) {
        this.deps.log?.warn('ghost confirm: delivery threw; treated as unavailable', {
          ghostId: params.ghostId,
          requestId,
          err: describeError(error),
        });
        reject(new Error('没有可挂靠的宿主窗口'));
        return;
      }
      if (!outcome || (typeof outcome === 'object' && 'delivered' in outcome && !outcome.delivered)) {
        reject(new Error('没有可挂靠的宿主窗口'));
        return;
      }
      const now = this.deps.now ?? Date.now;
      const broadcast = typeof outcome === 'object' && 'delivered' in outcome ? outcome : undefined;
      const delivery = typeof outcome === 'object' && !('delivered' in outcome) ? outcome : undefined;
      const timeoutMs = this.deps.timeoutMs ?? GHOST_CONFIRM_TIMEOUT_MS;
      const timeoutId = setTimeout(() => {
        this.deps.log?.warn('ghost confirm timed out', {
          ghostId: params.ghostId,
          requestId,
          ackCount: this.pending.get(requestId)?.ackedWindows.size ?? 0,
        });
        this.settle(requestId, 'timed-out', undefined, true);
      }, timeoutMs);
      const abort = () => this.settle(requestId, 'interrupted', undefined, true);
      signal?.addEventListener('abort', abort, { once: true });
      const entry: PendingConfirmEntry = {
        ghostId: params.ghostId,
        resolve, reject,
        windowId: delivery?.windowId,
        dismiss: delivery?.dismiss,
        timeoutId,
        deliveredAt: now(),
        ackedWindows: new Set(),
        ackTimedOut: false,
        stopWatchingTargets: new Map(),
        targets: new Map((broadcast?.targets ?? []).map((target) => [target.id, target])),
      };
      this.pending.set(requestId, entry);
      this.armAckObservation(requestId, entry);
      const stopWatching = delivery?.onClosed?.(() => this.settle(requestId, 'interrupted', undefined, false));
      const cleanup = () => {
        stopWatching?.();
        signal?.removeEventListener('abort', abort);
      };
      if (this.pending.get(requestId) === entry) entry.stopWatching = cleanup;
      else cleanup();
      for (const target of entry.targets.values()) {
        const stop = target.onClosed?.(() => {
          entry.stopWatchingTargets.get(target.id)?.();
          entry.stopWatchingTargets.delete(target.id);
          entry.targets.delete(target.id);
          entry.ackedWindows.delete(target.id);
          if (entry.targets.size === 0) this.settle(requestId, 'interrupted', undefined, false);
        });
        if (stop && entry.targets.has(target.id)) entry.stopWatchingTargets.set(target.id, stop);
        else stop?.();
      }
      if (signal?.aborted) abort();
    });
  }

  acknowledge(requestId: string, ackedBy?: number): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    if (ackedBy !== undefined && ((entry.windowId !== undefined && entry.windowId !== ackedBy) ||
        (entry.targets.size > 0 && !entry.targets.has(ackedBy)))) return false;
    const now = this.deps.now ?? Date.now;
    if (ackedBy !== undefined) entry.ackedWindows.add(ackedBy);
    if (entry.ackTimeoutId !== undefined) {
      clearTimeout(entry.ackTimeoutId);
      entry.ackTimeoutId = undefined;
    }
    this.deps.log?.info?.('ghost confirm: renderer ack', {
      ghostId: entry.ghostId,
      requestId,
      windowId: ackedBy ?? null,
      latencyMs: Math.max(0, now() - entry.deliveredAt),
      ...(entry.ackTimedOut ? { afterAckTimeout: true } : {}),
    });
    return true;
  }

  resolve(requestId: string, confirmed: unknown, answeredBy?: number): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    if (answeredBy !== undefined && ((entry.windowId !== undefined && entry.windowId !== answeredBy) ||
        (entry.targets.size > 0 && !entry.targets.has(answeredBy)))) return false;
    if (typeof confirmed !== 'boolean') {
      this.deps.log?.warn('ghost confirm: invalid decision shape, treated as declined', {
        requestId,
      });
    }
    this.settle(requestId, confirmed === true ? 'confirmed' : 'declined', answeredBy, false);
    return true;
  }

  cancelAll(ghostId?: string): void {
    for (const [requestId, entry] of Array.from(this.pending.entries())) {
      if (ghostId !== undefined && entry.ghostId !== ghostId) continue;
      this.settle(requestId, 'interrupted', undefined, true);
    }
  }

  invalidate(ghostId: string): void {
    for (const [requestId, entry] of this.pending) {
      if (entry.ghostId !== ghostId) continue;
      this.settle(requestId, 'interrupted', undefined, true, new PluginLifecycleInvalidated());
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  private armAckObservation(requestId: string, entry: PendingConfirmEntry): void {
    const ackTimeoutMs = this.deps.ackTimeoutMs ?? GHOST_CONFIRM_ACK_TIMEOUT_MS;
    if (ackTimeoutMs <= 0) return;
    entry.ackTimeoutId = setTimeout(() => {
      entry.ackTimeoutId = undefined;
      if (!this.pending.has(requestId)) return;
      if (entry.ackedWindows.size > 0) return;
      entry.ackTimedOut = true;
      this.raiseMainWindow(requestId);
      this.deps.log?.warn('ghost confirm: ack missing; forcing main window to front', {
        ghostId: entry.ghostId,
        requestId,
        targetCount: entry.targets.size,
        windowIds: [...entry.targets.keys()],
        ackTimeoutMs,
      });
    }, ackTimeoutMs);
  }

  private raiseMainWindow(requestId: string): void {
    const raise = this.deps.raiseMainWindow;
    if (!raise) return;
    try {
      raise(requestId);
    } catch (error) {
      this.deps.log?.warn('ghost confirm: failed to force main window to front', {
        requestId,
        err: describeError(error),
      });
    }
  }

  private settle(requestId: string, outcome: GhostConfirmOutcome, answeredBy?: number, dismiss = answeredBy === undefined, error?: Error): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timeoutId);
    entry.stopWatching?.();
    for (const stop of entry.stopWatchingTargets.values()) stop();
    entry.stopWatchingTargets.clear();
    if (dismiss) {
      try { entry.dismiss?.(requestId); } catch { }
    }
    if (entry.ackTimeoutId !== undefined) {
      clearTimeout(entry.ackTimeoutId);
      entry.ackTimeoutId = undefined;
    }
    const targets = [...entry.targets.values()];
    entry.targets.clear();
    const dismissed = targets.filter((target) => dismiss || (answeredBy !== undefined && target.id !== answeredBy));
    this.deps.log?.info?.('ghost confirm: settle', {
      ghostId: entry.ghostId,
      requestId,
      answeredBy: answeredBy ?? null,
      outcome,
      dismissed: dismissed.length,
    });
    if (error) entry.reject(error);
    else entry.resolve(outcome);
    for (const target of targets) {
      try {
        target.stopAttention?.();
      } catch (error) {
        this.deps.log?.warn('ghost confirm: failed to stop the taskbar flash', {
          requestId,
          err: describeError(error),
        });
      }
    }
    for (const target of dismissed) {
      try {
        target.dismiss();
      } catch (error) {
        this.deps.log?.warn('ghost confirm: failed to dismiss the duplicate dialog', {
          requestId,
          err: describeError(error),
        });
      }
    }

  }
}

let bridgeSingleton: GhostConfirmDialogBridge | null = null;

export function initGhostConfirmDialogBridge(
  deps: GhostConfirmDialogBridgeDeps,
): GhostConfirmDialogBridge {
  bridgeSingleton = new GhostConfirmDialogBridge(deps);
  return bridgeSingleton;
}

export function getGhostConfirmDialogBridge(): GhostConfirmDialogBridge | null {
  return bridgeSingleton;
}
