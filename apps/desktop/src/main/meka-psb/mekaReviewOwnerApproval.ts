import { randomUUID } from 'node:crypto';
import { app, BrowserWindow } from 'electron';
import { createMekaReviewOwnerApprovalError, type MekaReviewOwnerApprovalDecision, type MekaReviewOwnerApprovalErrorCode, type MekaReviewOwnerApprovalRequest } from '../../shared/meka-review-submit.js';
import { onAppSessionInvalidated } from '../appSessionState.js';
import { revealGhostConfirmWindow, selectGhostConfirmWindow } from '../cindy-brain/ghostConfirmDialogBridge.js';
import { isTrustedAppRendererWindow } from '../security/trustedAppRenderer.js';

const APPROVAL_TIMEOUT_MS = 60_000;
const MAX_PENDING_APPROVALS = 16;

export const MEKA_REVIEW_OWNER_APPROVAL_REQUESTED = 'meka-review-submit:owner-approval-requested';
export const MEKA_REVIEW_OWNER_APPROVAL_DISMISSED = 'meka-review-submit:owner-approval-dismissed';
export const MEKA_REVIEW_OWNER_APPROVAL_RESPOND = 'meka-review-submit:owner-approval-respond';

type ApprovalScope = { peer: string; sessionId: string };
type ApprovalInput = Omit<MekaReviewOwnerApprovalRequest, 'approvalId' | 'expiresAtMs'> & {
  peer: string;
  signal: AbortSignal;
  isCurrent(): boolean;
};
type ApprovalTarget = { senderId: number; dispose(): void };
type PresentApproval = (request: MekaReviewOwnerApprovalRequest, windowClosed: () => void) => ApprovalTarget | null;
type PendingApproval = ApprovalScope & {
  request: MekaReviewOwnerApprovalRequest;
  signal: AbortSignal;
  isCurrent(): boolean;
  onAbort: () => void;
  timer: ReturnType<typeof setTimeout>;
  completion: PromiseWithResolvers<void>;
  target?: ApprovalTarget;
};

function hasCurrentAuthority(isCurrent: () => boolean): boolean {
  try { return isCurrent(); } catch { return false; }
}

export class MekaReviewOwnerApprovalGate {
  private readonly pending: PendingApproval[] = [];
  private showing: PendingApproval | undefined;
  private stopped = false;

  constructor(private readonly present: PresentApproval) {}

  request(input: ApprovalInput): Promise<void> {
    if (this.stopped || input.signal.aborted || !hasCurrentAuthority(input.isCurrent)) {
      return Promise.reject(createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_CANCELLED'));
    }
    if (this.pending.length >= MAX_PENDING_APPROVALS) {
      return Promise.reject(createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_DENIED'));
    }
    const { peer, signal, sessionId, requesterName, action, summary, isCurrent } = input;
    const completion = Promise.withResolvers<void>();
    const request = { approvalId: randomUUID(), requesterName, action, sessionId, summary, expiresAtMs: Date.now() + APPROVAL_TIMEOUT_MS };
    const onAbort = () => this.settle(entry, 'MEKA_REVIEW_APPROVAL_CANCELLED');
    const timer = setTimeout(() => this.settle(entry, 'MEKA_REVIEW_APPROVAL_TIMEOUT'), APPROVAL_TIMEOUT_MS);
    const entry: PendingApproval = { peer, sessionId, request, signal, isCurrent, onAbort, timer, completion };
    this.pending.push(entry);
    signal.addEventListener('abort', onAbort, { once: true });
    this.showNext();
    return completion.promise;
  }

  respond(decision: MekaReviewOwnerApprovalDecision, senderId: number): boolean {
    const entry = this.showing;
    if (!entry || entry.request.approvalId !== decision.approvalId || entry.target?.senderId !== senderId ||
        typeof decision.approved !== 'boolean') return false;
    const error = this.check(entry);
    this.settle(entry, error ?? (decision.approved ? undefined : 'MEKA_REVIEW_APPROVAL_DENIED'));
    return error === undefined;
  }

  cancelByScope(scope: { peer: string } | { sessionId: string }): void {
    for (const entry of [...this.pending]) {
      if ('peer' in scope ? entry.peer === scope.peer : entry.sessionId === scope.sessionId) this.settle(entry, 'MEKA_REVIEW_APPROVAL_CANCELLED');
    }
  }

  cancelAll(): void {
    for (const entry of [...this.pending]) this.settle(entry, 'MEKA_REVIEW_APPROVAL_CANCELLED');
  }

  dispose(): void {
    this.stopped = true;
    this.cancelAll();
  }

  private check(entry: PendingApproval): MekaReviewOwnerApprovalErrorCode | undefined {
    if (entry.signal.aborted || !hasCurrentAuthority(entry.isCurrent)) return 'MEKA_REVIEW_APPROVAL_CANCELLED';
    if (Date.now() >= entry.request.expiresAtMs) return 'MEKA_REVIEW_APPROVAL_TIMEOUT';
  }

  private showNext(): void {
    const entry = this.pending[0];
    if (this.showing || !entry) return;
    const error = this.check(entry);
    if (error) { this.settle(entry, error); return; }
    this.showing = entry;
    let target: ApprovalTarget | null = null;
    try {
      target = this.present(entry.request, () => this.cancelAll());
    } catch { }
    if (this.showing !== entry) target?.dispose();
    else if (target) entry.target = target;
    else this.settle(entry, 'MEKA_REVIEW_APPROVAL_DENIED');
  }

  private settle(entry: PendingApproval, error?: MekaReviewOwnerApprovalErrorCode): void {
    const index = this.pending.indexOf(entry);
    if (index < 0) return;
    this.pending.splice(index, 1);
    clearTimeout(entry.timer);
    entry.signal.removeEventListener('abort', entry.onAbort);
    if (this.showing === entry) this.showing = undefined;
    try { entry.target?.dispose(); } catch { }
    if (error) entry.completion.reject(createMekaReviewOwnerApprovalError(error));
    else entry.completion.resolve();
    queueMicrotask(() => this.showNext());
  }
}

export function createDesktopMekaReviewOwnerApprovalGate(getMainWindow: () => BrowserWindow | null): MekaReviewOwnerApprovalGate {
  const gate = new MekaReviewOwnerApprovalGate((request, windowClosed) => {
    const window = selectGhostConfirmWindow<BrowserWindow>({ getFocusedWindow: () => BrowserWindow.getFocusedWindow(), getMainWindow,
      getAllWindows: () => BrowserWindow.getAllWindows(), isHostable: isTrustedAppRendererWindow });
    if (!window) return null;
    const sender = window.webContents;
    const navigating = (details: { isMainFrame?: boolean; isSameDocument?: boolean }, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
      if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) windowClosed();
    };
    const dispose = () => {
      window.removeListener('closed', windowClosed);
      sender.removeListener('destroyed', windowClosed);
      sender.removeListener('render-process-gone', windowClosed);
      sender.removeListener('did-start-navigation', navigating);
      if (window.isDestroyed()) return;
      try { window.flashFrame(false); } catch { }
      if (!sender.isDestroyed() && isTrustedAppRendererWindow(window)) sender.send(MEKA_REVIEW_OWNER_APPROVAL_DISMISSED, { approvalId: request.approvalId });
    };
    revealGhostConfirmWindow(window, { requestId: request.approvalId });
    window.once('closed', windowClosed);
    sender.once('destroyed', windowClosed);
    sender.once('render-process-gone', windowClosed);
    sender.on('did-start-navigation', navigating);
    try { sender.send(MEKA_REVIEW_OWNER_APPROVAL_REQUESTED, request); }
    catch { dispose(); return null; }
    return { senderId: sender.id, dispose };
  });
  const stop = onAppSessionInvalidated(() => gate.cancelAll());
  app.once('before-quit', () => { stop(); gate.dispose(); });
  return gate;
}
