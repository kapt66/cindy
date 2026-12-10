import {
  GHOST_CARD_HEIGHT_DEFAULT,
  GHOST_CARD_HEIGHT_MAX,
  GHOST_CARD_HEIGHT_MIN,
  GHOST_CARD_MIN_INTERVAL_MS,
  GHOST_CARD_REOPEN_WINDOW_MS,
  GHOST_CARD_WORKING_WINDOW_MS,
  GHOST_CARD_ID_KEY,
  GHOST_CARD_TURN_END_KEY,
  isTurnEndGhostCardHtml,
  type GhostToolCallResult,
} from '../../shared/ghost.js';
import { markGhostCardSuperseded } from '@cindy/maker-shared/ghost-card-form';
import { isMekaSubmitRunId, markMekaSubmitCard, readMekaSubmitCard, type MekaSubmitCardPresentation } from '../../shared/mekaSubmitCard.js';
import type { MekaSubmitScope } from '../../shared/mekaSubmitScope.js';
import {
  MEKA_SUBMIT_FLOW_UI_KIND,
  isMekaFlowActionCurrent,
  markMekaFlowMeta,
  mekaFlowMetaOf,
  mekaFlowRevision,
  type MekaFlowView,
} from '../../shared/mekaSubmitFlow.js';
import { parseMekaSubmitScope } from './mekaSubmitScope.js';
import { mekaFlowViewOf, parseMekaFlowUi, type ParsedMekaFlow } from './mekaSubmitFlow.js';
import { MEKA_SUBMIT_CONFIRM_ACTION_RE, mekaSubmitHandoffRevision } from './mekaSubmitApproval.js';

import type { SanitizeCardResult } from './cardSanitizer.js';

export function withCardToken(
  result: GhostToolCallResult,
  hasCard: boolean,
  callId: string,
  turnEnd = false,
): GhostToolCallResult {
  if (!hasCard || !result.ok) return result;
  const token = { [GHOST_CARD_ID_KEY]: callId, ...(turnEnd ? { [GHOST_CARD_TURN_END_KEY]: true } : {}) };
  if (result.result === null || result.result === undefined) {
    return { ok: true, result: token };
  }
  if (typeof result.result === 'object' && !Array.isArray(result.result)) {
    return {
      ok: true,
      result: { ...(result.result as Record<string, unknown>), ...token },
    };
  }
  return result;
}

export function parseCardHeightReport(
  callId: unknown,
  height: unknown,
): { ok: true; callId: string; height: number } | { ok: false; error: string } {
  if (typeof callId !== 'string' || callId.length === 0 || callId.length > 128) {
    return { ok: false, error: 'callId must be a non-empty string' };
  }
  if (typeof height !== 'number' || !Number.isFinite(height)) {
    return { ok: false, error: 'height must be a finite number' };
  }
  return {
    ok: true,
    callId,
    height: Math.min(GHOST_CARD_HEIGHT_MAX, Math.max(GHOST_CARD_HEIGHT_MIN, Math.round(height))),
  };
}

export interface GhostCardRow {
  callId: string;
  ghostId: string;
  sessionId: string | null;
  html: string;
  height: number;
  v: number;
  updatedAt: number;
}

export interface GhostCardPush {
  callId: string;
  sessionId?: string | null;
  ghostId: string;
  logicalGhostId?: string;
  toolUseId: string | null;
  startupToolName?: string;
  html: string;
  animatedHtml: string | null;
  height: number;
  state: 'working' | 'done' | null;
  mekaFlow?: MekaFlowView;
}

export interface GhostCardServiceDeps {
  hasCardSlot(ghostId: string): boolean;
  sanitize(html: string): SanitizeCardResult;
  persist(row: GhostCardRow): Promise<void>;
  broadcast(payload: GhostCardPush): void;
  onActivity?(info: {
    callId: string;
    ghostId: string;
    sessionId: string | null;
    state: 'working' | 'done' | null;
  }): void;
  now?(): number;
  log?: {
    debug(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

const GRACE_MS = 10_000;
const MEKA_FLOW_RECEIPT_GRACE_MS = 5 * 60_000;
const SWEEP_MIN_INTERVAL_MS = 30_000;

interface MekaFlowState {
  parsed: ParsedMekaFlow;
  waiting: boolean;
  suspended: boolean;
  pendingAction?: { actionId: string; cardSeq: number; at: number };
  lastAction?: { actionId: string; cardSeq: number; at: number };
  scopeOwnerCurrent?: () => boolean;
  lastPush?: { row: GhostCardRow; push: GhostCardPush; pending: Promise<void> };
}

interface CallEntry {
  ghostId: string;
  mekaSubmitModelCall?: boolean;
  mekaSubmit?: MekaSubmitCardPresentation;
  mekaSubmitRestoreChecked?: boolean;
  lastMekaSubmitPoster?: { row: GhostCardRow; push: GhostCardPush; pending: Promise<void> };
  mekaSubmitWrite?: Promise<void>;
  mekaSubmitLatest?: { html: string; working: boolean };
  mekaSubmitConfirmation?: { revision: string; consumed: boolean; current: boolean };
  mekaSubmitCallOrder?: number;
  mekaSubmitWaitAccepted?: boolean;
  mekaSubmitResume?: { runId: string; checkpoint: string };
  mekaSubmitHandoffCandidate?: number;
  mekaSubmitHandoff?: { after: number; revision?: string; previousRevision?: string };
  mekaSubmitScope?: { value: MekaSubmitScope; ownerCurrent: () => boolean };
  mekaFlow?: MekaFlowState;
  logicalGhostId?: string;
  tool?: string;
  toolUseId: string | null;
  startupToolName?: string;
  sessionId: string | null;
  sessionInstanceId?: string;
  remoteHostId: string | null | undefined;
  channel: 'session' | 'script';
  scriptWorkdir: string | null;
  scriptWritePath: string | null;
  hasCard: boolean;
  turnEnd?: boolean;
  lastAcceptedAt: number | null;
  settledAt: number | null;
  reopenedAt: number | null;
  workingSince: number | null;
}

export class GhostCardService {
  private readonly calls = new Map<string, CallEntry>();
  private readonly pendingWrites = new Map<Promise<void>, string>();
  private lastSweepAt = 0;
  private mekaSubmitStartedAt = 0;
  private mekaSubmitCallOrder = 0;

  constructor(private readonly deps: GhostCardServiceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private isWorkingActive(entry: CallEntry, now: number): boolean {
    return entry.workingSince !== null && now - entry.workingSince <= GHOST_CARD_WORKING_WINDOW_MS;
  }

  private sweep(): void {
    const now = this.now();
    if (now - this.lastSweepAt < SWEEP_MIN_INTERVAL_MS) return;
    this.lastSweepAt = now;
    for (const [callId, entry] of this.calls) {
      if (this.isWorkingActive(entry, now)) continue;
      if (entry.reopenedAt !== null) {
        if (now - entry.reopenedAt > GHOST_CARD_REOPEN_WINDOW_MS) this.calls.delete(callId);
        continue;
      }
      if (entry.settledAt !== null && now - entry.settledAt > GRACE_MS) {
        const flow = entry.mekaFlow;
        if (flow && flow.parsed.ui.phase !== 'receipt' &&
            now - entry.settledAt <= MEKA_FLOW_RECEIPT_GRACE_MS) continue;
        this.calls.delete(callId);
      }
    }
  }

  registerCall(
    callId: string,
    info: {
      ghostId: string;
      logicalGhostId?: string;
      tool?: string;
      mekaSubmitModelCall?: boolean;
      mekaSubmitResume?: { runId: string; checkpoint: string };
      toolUseId: string | null;
      startupToolName?: string;
      sessionId: string | null;
      sessionInstanceId?: string;
      remoteHostId?: string | null;
      scriptWorkdir?: string | null;
      scriptWritePath?: string | null;
      channel?: 'script';
    },
  ): void {
    this.sweep();
    this.calls.set(callId, {
      ghostId: info.ghostId,
      mekaSubmitModelCall: info.mekaSubmitModelCall,
      ...(info.mekaSubmitModelCall ? { mekaSubmitCallOrder: ++this.mekaSubmitCallOrder } : {}),
      mekaSubmitResume: info.mekaSubmitResume,
      ...(info.logicalGhostId !== undefined ? { logicalGhostId: info.logicalGhostId } : {}),
      ...(info.tool !== undefined ? { tool: info.tool } : {}),
      toolUseId: info.toolUseId,
      ...(info.startupToolName ? { startupToolName: info.startupToolName } : {}),
      sessionId: info.sessionId,
      sessionInstanceId: info.sessionInstanceId,
      remoteHostId: info.remoteHostId,
      channel: info.channel ?? 'session',
      scriptWorkdir: info.scriptWorkdir ?? null,
      scriptWritePath: info.scriptWritePath ?? null,
      hasCard: false,
      lastAcceptedAt: null,
      settledAt: null,
      reopenedAt: null,
      workingSince: null,
    });
  }

  finalizeCall(callId: string): boolean {
    const entry = this.calls.get(callId);
    if (!entry) return false;
    entry.settledAt = this.now();
    entry.lastMekaSubmitPoster = undefined;
    const flow = entry.mekaFlow;
    if (flow && flow.parsed.ui.phase === 'user' && !flow.suspended) {
      flow.suspended = true;
      flow.pendingAction = undefined;
      this.broadcastMekaFlow(entry);
    }
    return entry.hasCard;
  }

  private mekaFlowView(entry: CallEntry): MekaFlowView | undefined {
    const flow = entry.mekaFlow;
    if (!flow) return;
    const view = mekaFlowViewOf(flow.parsed.ui, { suspended: flow.suspended });
    if (flow.suspended) return view;
    if (flow.pendingAction) {
      return { ...view, phase: 'agent', actions: [], status: undefined };
    }
    return view;
  }

  private broadcastMekaFlow(entry: CallEntry): void {
    const view = this.mekaFlowView(entry);
    const last = entry.mekaFlow?.lastPush;
    if (!view || !last) return;
    this.deps.broadcast({ ...last.push, mekaFlow: view });
  }

  registerMekaSubmitWait(
    sender: string,
    payload: unknown,
    supports: (callId: string, sessionId: string, sessionInstanceId: string) => boolean,
  ): { ok: true; flowCard: 1; revision?: string } | { ok: false; errorCode: 'UNSUPPORTED' } {
    const unsupported = { ok: false, errorCode: 'UNSUPPORTED' } as const;
    if (!payload || typeof payload !== 'object') return unsupported;
    const { callId, runId } = payload as Record<string, unknown>;
    if (typeof callId !== 'string' || !callId.length || callId.length > 128 || !isMekaSubmitRunId(runId)) return unsupported;
    const entry = this.calls.get(callId);
    if (!entry || entry.ghostId !== sender || !entry.mekaSubmitModelCall || entry.tool !== 'submit' ||
        entry.channel !== 'session' || entry.remoteHostId !== null || !entry.sessionId || !entry.sessionInstanceId ||
        entry.settledAt !== null || entry.reopenedAt !== null || !this.deps.hasCardSlot(sender) ||
        (entry.mekaSubmit && (entry.mekaSubmit.runId !== runId || entry.mekaSubmit.phase === 'receipt')) ||
        (entry.mekaSubmitResume && entry.mekaSubmitResume.runId !== runId) ||
        (entry.mekaFlow && (entry.mekaFlow.parsed.ui.runId !== runId || entry.mekaFlow.parsed.ui.phase === 'receipt')) ||
        !supports(callId, entry.sessionId, entry.sessionInstanceId)) return unsupported;

    const poster = entry.lastMekaSubmitPoster;
    if (poster && poster.push.state === 'done' && !hasMekaSubmitControls(poster.row.html)) return unsupported;
    this.markMekaSubmitEntry(entry, runId);
    entry.mekaSubmitWaitAccepted = true;
    if (entry.mekaFlow) entry.mekaFlow.waiting = true;
    if (poster && entry.mekaSubmit) {
      entry.lastMekaSubmitPoster = undefined;
      const flow = entry.mekaFlow;
      let html = poster.row.html;
      if (flow) html = markMekaFlowMeta(html, mekaFlowMetaOf(flow.parsed.ui));
      html = markMekaSubmitCard(html, entry.mekaSubmit);
      const push: GhostCardPush = { ...poster.push, html, ...(flow ? { mekaFlow: this.mekaFlowView(entry) } : {}) };
      const pending = this.persistMekaAwareCard({ ...poster.row, html }, push, poster.pending);
      entry.mekaSubmitWrite = pending;
      if (flow) flow.lastPush = { row: { ...poster.row, html }, push, pending };
    }
    return { ok: true, flowCard: 1, ...(entry.mekaFlow ? { revision: mekaFlowRevision(entry.mekaFlow.parsed.ui.cardSeq) } : {}) };
  }

  markMekaSubmitModelCard(
    sender: string,
    callId: string,
    runId: unknown,
    supports: (callId: string, sessionId: string) => boolean,
  ): void {
    const entry = this.calls.get(callId);
    if (!entry || entry.ghostId !== sender || !entry.mekaSubmitModelCall || entry.tool !== 'submit' ||
        entry.remoteHostId !== null || !entry.sessionId || !entry.sessionInstanceId || entry.channel !== 'session' ||
        entry.settledAt !== null || entry.reopenedAt !== null || !isMekaSubmitRunId(runId) ||
        !this.deps.hasCardSlot(sender) || !supports(callId, entry.sessionId)) return;
    this.markMekaSubmitEntry(entry, runId);
  }

  private markMekaSubmitEntry(entry: CallEntry, runId: string): void {
    if (entry.mekaSubmit) return;
    this.mekaSubmitStartedAt = Math.max(this.now(), this.mekaSubmitStartedAt + 1);
    entry.mekaSubmit = { runId, startedAt: this.mekaSubmitStartedAt, phase: 'active' };
  }

  private persistMekaAwareCard(row: GhostCardRow, push: GhostCardPush, after?: Promise<void>): Promise<void> {
    const write = after ? after.then(() => this.deps.persist(row)) : this.deps.persist(row);
    const pending = write.catch((err) => {
      this.deps.log?.warn('ghost card persist failed', {
        callId: row.callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }).finally(() => {
      this.pendingWrites.delete(pending);
    });
    this.pendingWrites.set(pending, row.ghostId);
    this.deps.broadcast(push);
    return pending;
  }

  needsMekaSubmitRestore(callId: string): boolean {
    const entry = this.calls.get(callId);
    return !!entry && entry.reopenedAt !== null && !entry.mekaSubmit && !entry.mekaSubmitRestoreChecked;
  }

  reserveMekaSubmitConfirmation(
    card: { callId: string; ghostId: string; sessionId: string | null; html: string },
    actionId: string,
  ): (() => boolean) | null {
    const meka = readMekaSubmitCard(card.html);
    if (meka?.phase !== 'active') return null;
    const revision = mekaSubmitHandoffRevision(meka.runId, actionId);
    if (revision === undefined || !mekaSubmitActions(card.html).includes(actionId)) return null;
    const entry = this.calls.get(card.callId);
    if (entry && (entry.ghostId !== card.ghostId || entry.sessionId !== card.sessionId ||
        (entry.mekaSubmitLatest && (entry.mekaSubmitLatest.html !== card.html || entry.mekaSubmitLatest.working)))) return null;
    const mekaGuard = entry?.mekaSubmitConfirmation;
    if (revision === null) {
      if (mekaGuard || entry?.mekaSubmitHandoff || entry?.mekaSubmitHandoffCandidate !== undefined ||
          readMekaSubmitProtectedRevision(card.html) || readMekaSubmitHandoff(card.html)) return null;
      return () => {
        const current = this.calls.get(card.callId);
        return !current?.mekaSubmitConfirmation && !current?.mekaSubmitHandoff &&
          current?.mekaSubmitHandoffCandidate === undefined;
      };
    }
    if (!entry?.mekaSubmitLatest || !mekaGuard?.current || entry.mekaSubmitHandoffCandidate !== undefined ||
        entry.mekaSubmitHandoff?.revision !== revision || mekaGuard.revision !== revision || mekaGuard.consumed) return null;
    mekaGuard.consumed = true;
    return () => {
      const current = this.calls.get(card.callId);
      return current === entry && current.mekaSubmit?.runId === meka.runId &&
        current.mekaSubmit.phase === 'active' && current.mekaSubmitConfirmation === mekaGuard && mekaGuard.current;
    };
  }

  prepareMekaSubmitHandoff(
    card: { callId: string; ghostId: string; sessionId: string | null; html: string },
    actionId: string,
  ): { isCurrent(): boolean; record(): void } | null {
    const entry = this.calls.get(card.callId);
    const meka = readMekaSubmitCard(card.html);
    const mekaHandoff = entry?.mekaSubmitHandoff;
    const mekaCandidate = entry?.mekaSubmitHandoffCandidate;
    const isCurrent = () => meka?.phase === 'active' &&
      this.calls.get(card.callId) === entry && entry?.ghostId === card.ghostId &&
      entry.sessionId === card.sessionId && (!entry.mekaSubmitLatest || entry.mekaSubmitLatest.html === card.html) &&
      entry.mekaSubmitHandoff === mekaHandoff && entry.mekaSubmitHandoffCandidate === mekaCandidate &&
      (!mekaHandoff || !!mekaHandoff.revision) &&
      mekaSubmitActions(card.html).includes(actionId);
    if (!entry || !isCurrent()) return null;
    return { isCurrent, record: () => {
      entry.mekaSubmitHandoffCandidate = this.mekaSubmitCallOrder;
      if (entry.mekaSubmitConfirmation) entry.mekaSubmitConfirmation.current = false;
    } };
  }

  mekaSubmitCardActionCurrent(
    card: { callId: string; ghostId: string; sessionId: string | null; html: string },
    actionId: string,
  ): boolean {
    const entry = this.calls.get(card.callId);
    const mekaHandoff = entry?.mekaSubmitHandoff ?? readMekaSubmitHandoff(card.html);
    if (!mekaHandoff) {
      return readMekaSubmitCard(card.html)?.phase !== 'receipt' &&
        (!entry?.mekaSubmitLatest || (entry.mekaSubmitLatest.html === card.html && !entry.mekaSubmitLatest.working &&
          mekaSubmitActions(card.html).includes(actionId)));
    }
    return !!mekaHandoff.revision && readMekaSubmitCard(card.html)?.phase === 'active' &&
      actionId.endsWith(':' + mekaHandoff.revision) && mekaSubmitActions(card.html).includes(actionId) &&
      (!entry?.mekaSubmitLatest || (entry.mekaSubmitLatest.html === card.html && !entry.mekaSubmitLatest.working));
  }

  readMekaSubmitScope(callId: string, sessionId: string): MekaSubmitScope | null {
    const entry = this.calls.get(callId);
    if (!entry || entry.sessionId !== sessionId || !this.deps.hasCardSlot(entry.ghostId)) return null;
    const flow = entry.mekaFlow;
    if (flow) {
      if (entry.settledAt !== null || flow.suspended || flow.pendingAction ||
          flow.parsed.ui.phase !== 'user' || flow.parsed.ui.body.kind !== 'scope' ||
          !flow.parsed.scope || !flow.scopeOwnerCurrent?.()) return null;
      return flow.parsed.scope;
    }
    const scope = entry.mekaSubmitScope;
    if (!scope || !scope.ownerCurrent()) return null;
    return scope.value;
  }

  mekaFlowRunId(callId: string): string | undefined {
    return this.calls.get(callId)?.mekaFlow?.parsed.ui.runId;
  }

  prepareMekaFlowAction(
    ghostId: string,
    callId: string,
    sessionId: string,
    actionId: string,
  ): { isCurrent(): boolean; record(): void; revert(): void } | null {
    const entry = this.calls.get(callId);
    const flow = entry?.mekaFlow;
    if (!entry || !flow || entry.ghostId !== ghostId || entry.sessionId !== sessionId) return null;
    const ui = flow.parsed.ui;
    if (entry.settledAt !== null || entry.reopenedAt !== null || flow.suspended ||
        ui.phase !== 'user' || !isMekaFlowActionCurrent(actionId, ui.cardSeq)) return null;
    if (!flow.parsed.allowedActionIds.has(actionId)) return null;
    const action = { actionId, cardSeq: ui.cardSeq, at: this.now() };
    const isCurrent = () => {
      const current = this.calls.get(callId);
      const currentFlow = current?.mekaFlow;
      return current === entry && !!currentFlow && !currentFlow.suspended && current.settledAt === null &&
        currentFlow.parsed.ui.runId === ui.runId && currentFlow.parsed.ui.phase !== 'receipt' &&
        (currentFlow.lastAction === undefined || currentFlow.lastAction === action);
    };
    return {
      isCurrent,
      record: () => {
        flow.pendingAction = action;
        flow.lastAction = action;
        this.broadcastMekaFlow(entry);
      },
      revert: () => {
        if (flow.pendingAction === action) flow.pendingAction = undefined;
        if (flow.lastAction === action) flow.lastAction = undefined;
        this.broadcastMekaFlow(entry);
      },
    };
  }

  isTurnEnd(callId: string): boolean {
    return this.calls.get(callId)?.turnEnd === true;
  }

  hasCard(callId: string): boolean {
    return this.calls.get(callId)?.hasCard ?? false;
  }

  async flushWrites(): Promise<void> { await Promise.all(this.pendingWrites.keys()); }

  ownerOf(callId: string): string | null {
    return this.calls.get(callId)?.ghostId ?? null;
  }

  async relocateGhost(fromPart: string, toPart: string): Promise<void> {
    for (const entry of this.calls.values()) {
      if (entry.ghostId === fromPart) entry.ghostId = toPart;
    }
    await Promise.all(
      [...this.pendingWrites]
        .filter(([, ghostId]) => ghostId === fromPart)
        .map(([pending]) => pending),
    );
  }

  callInfoOf(callId: string): { ghostId: string; sessionId: string | null; scriptWorkdir: string | null } | null {
    const e = this.calls.get(callId);
    return e ? { ghostId: e.ghostId, sessionId: e.sessionId, scriptWorkdir: e.scriptWorkdir } : null;
  }

  inFlightCallInfoOf(callId: string): { ghostId: string; sessionId: string | null; sessionInstanceId?: string; remoteHostId: string | null | undefined; scriptWorkdir: string | null; scriptWritePath: string | null; channel: 'session' | 'script'; tool?: string } | null {
    const e = this.calls.get(callId);
    if (!e || e.settledAt !== null || e.reopenedAt !== null) return null;
    return { ghostId: e.ghostId, sessionId: e.sessionId, ...(e.sessionInstanceId ? { sessionInstanceId: e.sessionInstanceId } : {}), remoteHostId: e.remoteHostId, scriptWorkdir: e.scriptWorkdir, scriptWritePath: e.scriptWritePath, channel: e.channel, ...(e.tool !== undefined ? { tool: e.tool } : {}) };
  }

  reopenForTool(sender: string, callId: string, sourceCallId: string, target: { ghostId: string; sessionId: string | null }): boolean {
    const source = this.inFlightCallInfoOf(sourceCallId);
    if (!source || source.ghostId !== sender || target.ghostId !== sender ||
        source.channel !== 'session' || !source.sessionId || source.sessionId !== target.sessionId) return false;
    this.reopenForAction(callId, target);
    return true;
  }

  reopenForAction(callId: string, info: { ghostId: string; sessionId: string | null }): void {
    this.sweep();
    const now = this.now();
    const existing = this.calls.get(callId);
    if (existing) {
      const flow = existing.mekaFlow;
      if (flow) {
        if (existing.settledAt !== null || flow.suspended || flow.parsed.ui.phase !== 'user') return;
        existing.lastAcceptedAt = null;
        return;
      }
      existing.settledAt = null;
      existing.reopenedAt = now;
      existing.lastAcceptedAt = null;
      return;
    }
    this.calls.set(callId, {
      ghostId: info.ghostId,
      toolUseId: null,
      sessionId: info.sessionId,
      remoteHostId: undefined,
      channel: 'session',
      scriptWorkdir: null,
      scriptWritePath: null,
      hasCard: true,
      lastAcceptedAt: null,
      settledAt: null,
      reopenedAt: now,
      workingSince: null,
    });
  }

  handleCardUpdate(
    senderGhostId: string,
    payload: unknown,
    hostMail = false,
    restoredMekaSubmit?: { ghostId: string; sessionId: string | null; html: string } | null,
    mekaScopeOwnerCurrent?: () => boolean,
    mekaSourceCurrent?: () => boolean,
    mekaSenderCurrent?: () => boolean,
    mekaFlowAllowed = false,
  ): { accepted: boolean; reason?: string } {
    this.sweep();
    const reject = (reason: string, meta?: Record<string, unknown>) => {
      this.deps.log?.warn(`ghost card-update rejected: ${reason}`, {
        senderGhostId,
        ...meta,
      });
      return { accepted: false, reason };
    };

    if (typeof payload !== 'object' || payload === null) return reject('bad-shape');
    const p = payload as Record<string, unknown>;
    if (p.type !== 'card-update') return reject('bad-shape');
    if (typeof p.callId !== 'string' || p.callId.length === 0 || p.callId.length > 128) {
      return reject('bad-call-id');
    }
    if (typeof p.html !== 'string') return reject('bad-html');
    if (p.v !== undefined && p.v !== 1 && p.v !== 2) return reject('bad-version');
    const cardVersion = p.v === 2 ? 2 : 1;
    if (p.state !== undefined && p.state !== 'working' && p.state !== 'done') {
      return reject('bad-state');
    }
    const activityState = p.state === 'working' || p.state === 'done' ? p.state : null;
    if (p.supersededBy !== undefined && (hostMail || typeof p.supersededBy !== 'string' ||
        p.supersededBy !== p.sourceCallId || p.supersededBy === p.callId || !/^[A-Za-z0-9_:.-]{1,128}$/.test(p.supersededBy))) {
      return reject('bad-superseded-by', { callId: p.callId });
    }
    const supersededBy = typeof p.supersededBy === 'string' ? p.supersededBy : undefined;

    const entry = this.calls.get(p.callId);
    if (!entry) return reject('unknown-call', { callId: p.callId });
    if (entry.ghostId !== senderGhostId) {
      return reject('not-owner', { callId: p.callId, owner: entry.ghostId });
    }
    if (entry.channel === 'script') return reject('script-call-no-card', { callId: p.callId });
    if (!hostMail && !this.deps.hasCardSlot(senderGhostId)) return reject('no-card-slot');
    const restored = entry.reopenedAt !== null && restoredMekaSubmit?.ghostId === senderGhostId &&
      restoredMekaSubmit.sessionId === entry.sessionId ? readMekaSubmitCard(restoredMekaSubmit.html) : undefined;
    const mekaSubmit = !hostMail ? (entry.mekaSubmit ?? restored) : undefined;
    if (restoredMekaSubmit !== undefined) entry.mekaSubmitRestoreChecked = true;

    const rawUi = p.ui;
    const flowUiKind = rawUi !== null && typeof rawUi === 'object' && !Array.isArray(rawUi) &&
      (rawUi as Record<string, unknown>).kind === MEKA_SUBMIT_FLOW_UI_KIND;
    if (flowUiKind && (hostMail || !mekaFlowAllowed)) return reject('meka-flow-not-allowed');
    const flowParsed = flowUiKind ? parseMekaFlowUi(rawUi) : undefined;
    if (flowUiKind && !flowParsed) return reject('bad-meka-flow');
    if (flowParsed) {
      if (p.mekaSubmitRunId !== flowParsed.ui.runId) return reject('meka-flow-run-mismatch');
      if (!entry.mekaSubmitModelCall || entry.tool !== 'submit' || entry.channel !== 'session' ||
          entry.remoteHostId !== null || !entry.sessionId || !entry.sessionInstanceId ||
          !this.deps.hasCardSlot(senderGhostId)) return reject('meka-flow-not-submit');
      const previous = entry.mekaFlow;
      if (previous?.parsed.ui.phase === 'receipt') return reject('meka-flow-receipt-terminal');
      if (entry.settledAt !== null && flowParsed.ui.phase !== 'receipt') {
        return reject('meka-flow-settled', { callId: p.callId });
      }
      if (previous) {
        if (previous.parsed.ui.runId !== flowParsed.ui.runId) return reject('meka-flow-run-mismatch');
        if (flowParsed.ui.cardSeq <= previous.parsed.ui.cardSeq) return reject('meka-flow-stale');
      } else if (entry.mekaSubmit?.phase === 'receipt') {
        return reject('meka-flow-receipt-terminal');
      }
      if (supersededBy) return reject('meka-flow-superseded');
    }

    const now = this.now();
    const flowReceipt = !!flowParsed && flowParsed.ui.phase === 'receipt' && entry.settledAt !== null &&
      now - entry.settledAt <= MEKA_FLOW_RECEIPT_GRACE_MS;
    if (
      !this.isWorkingActive(entry, now) &&
      entry.settledAt !== null &&
      now - entry.settledAt > GRACE_MS &&
      !flowReceipt
    ) {
      return reject('too-late', { callId: p.callId });
    }
    const couldBeMekaReceipt = mekaSubmit?.phase === 'active' &&
      (p.mekaSubmitPhase === 'receipt' || (p.mekaSubmitPhase === undefined && activityState === 'done'));
    const rateLimited = (
      entry.lastAcceptedAt !== null &&
      now - entry.lastAcceptedAt < GHOST_CARD_MIN_INTERVAL_MS && !hostMail
    );
    if (rateLimited && !couldBeMekaReceipt && !flowReceipt) {
      return reject('rate-limited', { callId: p.callId });
    }

    const heightRaw = typeof p.height === 'number' && Number.isFinite(p.height)
      ? Math.round(p.height)
      : GHOST_CARD_HEIGHT_DEFAULT;
    const height = Math.min(GHOST_CARD_HEIGHT_MAX, Math.max(GHOST_CARD_HEIGHT_MIN, heightRaw));

    const sanitized = hostMail ? { ok: true as const, html: p.html, animatedHtml: undefined } : this.deps.sanitize(p.html);
    if (!sanitized.ok) return reject(`sanitize:${sanitized.reason}`, { callId: p.callId });
    let mekaHandoff: CallEntry['mekaSubmitHandoff'];
    let mekaActions: string[] = [];
    let mekaCandidate: number | undefined;
    let mekaSubmitReceipt = false;
    if (!flowParsed) {
      mekaHandoff = entry.mekaSubmitHandoff ?? (restored && restoredMekaSubmit
        ? readMekaSubmitHandoff(restoredMekaSubmit.html) : undefined);
      mekaActions = mekaSubmitActions(sanitized.html);
      mekaCandidate = entry.mekaSubmitHandoffCandidate;
      if (mekaSubmit && entry.mekaSubmitHandoffCandidate !== undefined && mekaSenderCurrent?.() &&
          p.mekaSubmitRunId === mekaSubmit.runId && p.mekaSubmitPhase === 'active' &&
          activityState === 'done' && !hasMekaSubmitControls(sanitized.html) && !supersededBy && p.sourceCallId === undefined) {
        mekaHandoff = { after: entry.mekaSubmitHandoffCandidate, previousRevision: mekaHandoff?.revision };
        mekaCandidate = undefined;
      } else if (!mekaHandoff && mekaActions.some(action => /^m[0-9a-f]{8}:ar:/.test(action))) {
        mekaCandidate = undefined;
      }
      if (mekaSubmit && mekaHandoff) {
        if (p.mekaSubmitRunId !== mekaSubmit.runId) return reject('meka-submit-run-mismatch');
        if (!mekaHandoff.revision && mekaActions.length) {
          const mekaSource = typeof p.sourceCallId === 'string' ? this.calls.get(p.sourceCallId) : undefined;
          const mekaRevision = mekaActions[0].split(':').at(-1);
          if (!mekaSourceCurrent?.() || mekaSource?.ghostId !== senderGhostId || mekaSource.sessionId !== entry.sessionId ||
              !mekaSource.mekaSubmitWaitAccepted || mekaSource.mekaSubmit?.runId !== mekaSubmit.runId ||
              mekaSource.mekaSubmitResume?.runId !== mekaSubmit.runId ||
              (mekaSource.mekaSubmitCallOrder ?? 0) <= mekaHandoff.after ||
              !mekaRevision || !/^[0-9a-f]{16}$/.test(mekaRevision) ||
              mekaActions.some(action => !action.endsWith(':' + mekaRevision)) ||
              mekaHandoff.previousRevision === mekaRevision ||
              readMekaSubmitProtectedRevision(restoredMekaSubmit?.html ?? '') === mekaRevision ||
              entry.mekaSubmitConfirmation?.revision === mekaRevision) return reject('meka-submit-handoff-stale');
          mekaHandoff = { after: mekaHandoff.after, revision: mekaRevision };
        } else {
          if (!mekaHandoff.revision && (p.mekaSubmitPhase !== 'active' || activityState !== 'done' || hasMekaSubmitControls(sanitized.html))) {
            return reject('meka-submit-handoff-stale');
          }
          if (mekaHandoff.revision && p.mekaSubmitPhase === 'active' && activityState === 'done' &&
              !hasMekaSubmitControls(sanitized.html)) return reject('meka-submit-handoff-stale');
          const currentRevision = mekaHandoff.revision;
          if (currentRevision && mekaActions.some(action => !action.endsWith(':' + currentRevision))) {
            return reject('meka-submit-handoff-stale');
          }
        }
      }
      if (mekaSubmit?.phase === 'receipt' &&
          (activityState === 'working' || p.mekaSubmitPhase === 'active' || hasMekaSubmitControls(sanitized.html))) {
        return reject('meka-submit-already-receipted', { callId: p.callId });
      }
      mekaSubmitReceipt = couldBeMekaReceipt && !hasMekaSubmitControls(sanitized.html);
      if (rateLimited && !mekaSubmitReceipt) return reject('rate-limited', { callId: p.callId });
    }

    entry.hasCard = true;
    entry.turnEnd = isTurnEndGhostCardHtml(sanitized.html);
    entry.lastAcceptedAt = now;
    if (activityState === 'working') {
      if (entry.workingSince === null) entry.workingSince = now;
    } else if (activityState === 'done') {
      entry.workingSince = null;
    }

    let html = supersededBy ? markGhostCardSuperseded(sanitized.html, supersededBy) : sanitized.html;
    if (flowParsed) {
      const startedAt = entry.mekaSubmit?.startedAt ??
        (this.mekaSubmitStartedAt = Math.max(now, this.mekaSubmitStartedAt + 1));
      entry.mekaSubmit = {
        runId: flowParsed.ui.runId,
        startedAt,
        phase: flowParsed.ui.phase === 'receipt' ? 'receipt' : 'active',
      };
      html = markMekaSubmitCard(markMekaFlowMeta(html, mekaFlowMetaOf(flowParsed.ui)), entry.mekaSubmit);
      const previousFlow = entry.mekaFlow;
      entry.mekaFlow = {
        parsed: flowParsed,
        waiting: false,
        suspended: false,
        ...(previousFlow?.lastAction && previousFlow.parsed.ui.cardSeq === flowParsed.ui.cardSeq
          ? { lastAction: previousFlow.lastAction } : {}),
        ...(flowParsed.ui.body.kind === 'scope' && mekaScopeOwnerCurrent
          ? { scopeOwnerCurrent: mekaScopeOwnerCurrent } : {}),
      };
      entry.mekaSubmitScope = undefined;
      entry.mekaSubmitLatest = undefined;
    } else if (mekaSubmit) {
      const restoreRevision = restoredMekaSubmit && restored
        ? readMekaSubmitProtectedRevision(restoredMekaSubmit.html) : undefined;
      const mekaGuard = entry.mekaSubmitConfirmation ?? (restoreRevision
        ? { revision: restoreRevision, consumed: true, current: false } : undefined);
      const mekaRevisions = mekaActions.filter(action => MEKA_SUBMIT_CONFIRM_ACTION_RE.test(action))
        .map(action => mekaSubmitHandoffRevision(mekaSubmit.runId, action));
      const mekaRevision = mekaRevisions.find((revision): revision is string => typeof revision === 'string');
      if ((mekaRevision && mekaHandoff?.revision !== mekaRevision) ||
          ((mekaGuard || mekaHandoff || mekaRevision) && mekaRevisions.some(revision => revision !== mekaRevision || !revision))) {
        return reject('meka-submit-confirmation-downgrade', { callId: p.callId });
      }
      const mekaDecision = !mekaSubmitReceipt && !supersededBy && activityState !== 'working' && !!mekaRevision;
      if (mekaDecision && mekaRevision !== mekaGuard?.revision) {
        if (mekaGuard) mekaGuard.current = false;
        entry.mekaSubmitConfirmation = { revision: mekaRevision, consumed: false, current: true };
      } else if (mekaGuard) {
        mekaGuard.current &&= (mekaDecision && !mekaGuard.consumed) ||
          (!mekaSubmitReceipt && !supersededBy && activityState === 'working' && !hasMekaSubmitControls(sanitized.html));
        entry.mekaSubmitConfirmation = mekaGuard;
      }
      entry.mekaSubmitHandoff = mekaHandoff;
      entry.mekaSubmitHandoffCandidate = mekaCandidate;
      entry.mekaSubmit = mekaSubmitReceipt ? { ...mekaSubmit, phase: 'receipt' } : mekaSubmit;
      if (mekaHandoff) html += '<!--cindy:meka-handoff:' +
        (mekaHandoff.revision ?? ('agent' + (mekaHandoff.previousRevision ? ':' + mekaHandoff.previousRevision : ''))) + '-->';
      if (entry.mekaSubmitConfirmation) html += '<!--cindy:meka-confirmation:' + entry.mekaSubmitConfirmation.revision + '-->';
      html = markMekaSubmitCard(html, entry.mekaSubmit);
      entry.mekaSubmitLatest = { html, working: activityState === 'working' };
    }
    if (!flowParsed) {
      const nativeScope = entry.mekaSubmit?.phase === 'active' && !hostMail && !supersededBy &&
        activityState !== 'working' && mekaScopeOwnerCurrent?.() ? parseMekaSubmitScope(p.ui, sanitized.html) : undefined;
      entry.mekaSubmitScope = nativeScope && mekaScopeOwnerCurrent
        ? { value: nativeScope, ownerCurrent: mekaScopeOwnerCurrent } : undefined;
    }
    const row: GhostCardRow = {
      callId: p.callId,
      ghostId: senderGhostId,
      sessionId: entry.sessionId,
      html,
      height,
      v: cardVersion,
      updatedAt: now,
    };
    const push: GhostCardPush = {
      callId: p.callId,
      sessionId: entry.sessionId,
      ghostId: senderGhostId,
      ...(entry.logicalGhostId !== undefined ? { logicalGhostId: entry.logicalGhostId } : {}),
      toolUseId: entry.toolUseId,
      ...(entry.startupToolName ? { startupToolName: entry.startupToolName } : {}),
      html,
      animatedHtml: supersededBy ? null : sanitized.animatedHtml ?? null,
      height,
      state: activityState,
      ...(flowParsed ? { mekaFlow: this.mekaFlowView(entry) } : {}),
    };
    const pending = this.persistMekaAwareCard(row, push, entry.mekaSubmitWrite);
    if (flowParsed && entry.mekaFlow) {
      entry.mekaFlow.lastPush = { row, push, pending };
      entry.mekaSubmitWrite = pending;
    } else if (entry.mekaSubmit) entry.mekaSubmitWrite = pending;
    if (!hostMail && entry.mekaSubmitModelCall && !entry.mekaSubmit && entry.remoteHostId === null &&
        entry.settledAt === null && entry.reopenedAt === null) {
      entry.lastMekaSubmitPoster = { row, push, pending };
    }
    if (entry.reopenedAt !== null || activityState !== null) {
      this.deps.onActivity?.({
        callId: p.callId,
        ghostId: senderGhostId,
        sessionId: entry.sessionId,
        state: activityState,
      });
    }
    this.deps.log?.debug('ghost card accepted', { callId: p.callId, height });
    return { accepted: true };
  }
}

function readMekaSubmitProtectedRevision(html: string): string | undefined {
  return /<!--cindy:meka-confirmation:([A-Za-z0-9_-]{1,115})--><!--cindy:meka-submit:/.exec(html)?.[1];
}

function readMekaSubmitHandoff(html: string): CallEntry['mekaSubmitHandoff'] {
  const match = /<!--cindy:meka-handoff:(agent|[0-9a-f]{16})(?::([0-9a-f]{16}))?-->(?:<!--cindy:meka-confirmation:[A-Za-z0-9_-]+-->)?<!--cindy:meka-submit:/.exec(html);
  return match ? { after: 0, ...(match[1] === 'agent' ? { previousRevision: match[2] } : { revision: match[1] }) } : undefined;
}

function mekaSubmitActions(html: string): string[] {
  return [...html.matchAll(/<[^<>]+ data-ghost-action="([^"]+)"[^<>]*>/g)]
    .filter(match => /^m[0-9a-f]{8}:/.test(match[1]) && !/ disabled(?:[\s=>])/.test(match[0]))
    .map(match => match[1]);
}

function hasMekaSubmitControls(html: string): boolean {
  return /\sdata-ghost-(?:action|form)=/.test(html);
}
