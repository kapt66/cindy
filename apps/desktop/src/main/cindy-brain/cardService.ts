/**
 * cardService.ts — 意识聊天卡片供片服务(卡槽③海报模式)。
 *
 * 职责:承接管子上行的 card-update 消息,做完整校验链后落库 + 推送:
 *   形状 → callId 已注册 → 归属验身(这单是不是派给你的)→ 卡槽声明 →
 *   晚到宽限 → 限速 → 体积/height clamp → sanitize → persist → broadcast。
 * 一切拒绝只记日志,对沙箱静默(与 tool-result / previewGate 同纪律,
 * 不给恶意包探测面)。
 *
 * 生命周期:mcp-integrations/ghost.ts 在派发 tool-call 前 registerCall,
 * 拿到结果后 finalizeCall(返回"这单是否供过卡",据此决定要不要往结果里
 * 注 xdt_card_id)。finalize 后留 GRACE_MS 宽限窗兜"最后一版在交卷竞态里
 * 晚到"的毛刺,窗外拒绝——无限接受会给已完结消息留远程改写面。
 *
 * 无会话调用方(2026-08-04,scheduler「仅运行脚本」通道):脚本经 broker 直调
 * 意识,没有 agent session,但意识泄洪落盘(root:'workdir')仍凭 callId 定位
 * 写入根。broker 同样在派发前 registerCall、交卷后 finalizeCall,登记时把
 * schedule.workingDir 记为条目的 scriptWorkdir(sessionId 恒 null)——fs 槽
 * 凭它把写盘钳在该目录内,条目随同一套 finalize/宽限/清扫节奏失效,旧
 * callId 不能跨调用复用(与 inFlightCallInfoOf 注释的目录授权不变量同源)。
 * 脚本通道条目拒绝卡片供片(sessionId/toolUseId 均无锚,broadcast 出去是
 * 孤儿卡)。
 *
 * 依赖全注入(规则 14),纯逻辑可用内存 harness 直测,不碰 Electron。
 */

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

/**
 * 把卡片配对令牌(xdt_card_id = callId)注入工具调用结果(纯函数,供
 * mcp-integrations/ghost.ts 编排调用):
 * - 没供过卡 / 失败结果:原样返回(模型永远看不到内部 UUID);
 * - result 为纯对象:注入令牌键;
 * - result 为 null/undefined:升格为只含令牌的对象;
 * - 原始值/数组:保持原样(注入会改形状;手册教"要供卡就交 JSON 对象")。
 */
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

/**
 * report-height IPC 的参数校验 + clamp(纯函数抽出,规则 14:handler 体可
 * 直接单测)。clamp 与供片/renderer 同一对常量,三处不漂移。
 */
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

/** 落库行(html 已是净化产物,renderer 直接用)。 */
export interface GhostCardRow {
  callId: string;
  ghostId: string;
  sessionId: string | null;
  html: string;
  height: number;
  v: number;
  updatedAt: number;
}

/** 推送给 renderer 的载荷(带 html,免回查)。 */
export interface GhostCardPush {
  callId: string;
  /** Host-owned task scope; older senders may omit it. */
  sessionId?: string | null;
  ghostId: string;
  /** 物理键与逻辑身份不同时，供进行中调用按 namespace 精确配对。 */
  logicalGhostId?: string;
  /** agent 侧 tool_use id(claude 路径有,codex 为 null → renderer 走启发式锚定)。 */
  toolUseId: string | null;
  /** Host-selected MCP alias for a named plugin tool, used before a result exists. */
  startupToolName?: string;
  /** 静态版(settle 后 / 历史回放用;与落库内容一致)。 */
  html: string;
  /**
   * 动画版(意识自绘动画,keyframes 已过合成器白名单校验;仅 running 期间
   * 装进画布,**从不落库**——历史卡永远静止)。无动画/校验不过为 null,
   * renderer 回退主机统一扫光。
   */
  animatedHtml: string | null;
  height: number;
  /**
   * 意识声明的后台活动状态(card-action 干活场景):'working' = 过程态卡
   * (renderer 可给该卡挂运行扫光),'done' = 终版。未声明为 null。从不落库
   * ——历史回放的卡永远静止。
   */
  state: 'working' | 'done' | null;
  /**
   * Meka 提交流程卡的宿主视图（声明式卡面）。只对当前接受的那一版有效；
   * 旧插件/旧卡没有它，renderer 走原 HTML 卡路径。
   */
  mekaFlow?: MekaFlowView;
}

export interface GhostCardServiceDeps {
  /** 该意识是否声明了 card 卡槽(装载态现查,卸载/沉睡后拒)。 */
  hasCardSlot(ghostId: string): boolean;
  sanitize(html: string): SanitizeCardResult;
  /** upsert by callId;失败仅记日志(推送已发,重启后可能缺历史卡,可接受)。 */
  persist(row: GhostCardRow): Promise<void>;
  broadcast(payload: GhostCardPush): void;
  /**
   * 后台活动信号(会话呼吸链路,可选):每次**被接受**且(处于重开态,或
   * 显式声明了 state)的 card-update 上报一次。未声明 state 的普通
   * tool-call 供片不报——那时会话本就有真实 turn 运行态,重复上报只添乱。
   * state 为意识声明值(未声明 null,由跟踪器按 TTL 兜底)。
   */
  onActivity?(info: {
    callId: string;
    ghostId: string;
    sessionId: string | null;
    state: 'working' | 'done' | null;
  }): void;
  /** 时钟注入(限速/宽限窗用;缺省 Date.now)。 */
  now?(): number;
  log?: {
    debug(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

/** finalize 后仍接受 card-update 的宽限窗 ms。 */
const GRACE_MS = 10_000;
/** 新流程回执可能晚于工具交卷一帧；回执只用于历史展示，给更长的宽容窗。 */
const MEKA_FLOW_RECEIPT_GRACE_MS = 5 * 60_000;
/** 注册表清扫间隔的懒触发下限(每次写操作顺手扫,无定时器)。 */
const SWEEP_MIN_INTERVAL_MS = 30_000;

interface MekaFlowState {
  parsed: ParsedMekaFlow;
  waiting: boolean;
  /** 工具调用已结束但流程未收口：renderer 只渲染不可操作墓碑。 */
  suspended: boolean;
  /** 用户已点、等待插件供下一版之间的乐观收起。 */
  pendingAction?: { actionId: string; cardSeq: number; at: number };
  /** 最近一次被接受的点击（确认票据以它为世代）。 */
  lastAction?: { actionId: string; cardSeq: number; at: number };
  scopeOwnerCurrent?: () => boolean;
  /** 最近一次广播的推送，用于乐观收起/回滚/墓碑原地更新。 */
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
  /** 被调用的插件工具名(ghost_call 登记时提供；其它通道省略)。 */
  tool?: string;
  toolUseId: string | null;
  startupToolName?: string;
  sessionId: string | null;
  sessionInstanceId?: string;
  /**
   * SSH remote 会话的 host id；本地会话必须显式登记 null。省略表示调用方
   * 没有提供 locality 事实，能力消费方必须 fail closed，不能当成本地。
   */
  remoteHostId: string | null | undefined;
  /**
   * 调用通道:'session' = 会话内 ghost_call(默认);'script' = scheduler
   * 「仅运行脚本」broker 直调。显式字段而非由 sessionId/scriptWorkdir 推导
   * ——workingDir 空白的脚本条目(scriptWorkdir null)也必须被识别为脚本
   * 通道(拒卡判据),不能与会话通道的无会话调用混淆(review m2)。
   */
  channel: 'session' | 'script';
  /**
   * 脚本通道(「仅运行脚本」broker 直调)的落盘根:登记时取 schedule.workingDir,
   * 普通会话调用恒 null。fs 槽 root:'workdir' 在 sessionId 为空时凭它定位
   * 写入根(授权来源 = schedule 自身的工作目录配置,意识自报路径被钳在根内)。
   */
  scriptWorkdir: string | null;
  /**
   * 脚本声明的唯一可写相对路径(broker 登记的 out_file 原值):非 null 时
   * fs 槽只放行恰好等于它的写入——调用在途期间插件也写不了根内其它文件
   * (review P1 第五轮:写窗收窄到脚本声明的单个文件)。
   */
  scriptWritePath: string | null;
  hasCard: boolean;
  /** 最新一版卡片声明了排到本轮末尾。 */
  turnEnd?: boolean;
  lastAcceptedAt: number | null;
  settledAt: number | null;
  /**
   * 被 card-action 重开的时刻(交互卡按钮点击后重开卡片更新窗口)。非 null =
   * 处于重开态:settledAt 归 null(不再判 too-late),窗外由懒清扫按
   * GHOST_CARD_REOPEN_WINDOW_MS 回收。普通 in-flight 单为 null。
   */
  reopenedAt: number | null;
  /**
   * 首个被接受的 state:'working' 版本时刻。非 null 且在
   * GHOST_CARD_WORKING_WINDOW_MS 内 = 跨调用更新窗口打开(不判 too-late、
   * 不被清扫)——生成类流程把过程卡钉在提交调用卡位、由轮询调用跨卡位刷
   * 进度靠它。固定起点不滑动(有界豁免,防连续 working 无限续命);
   * state:'done' 归 null 关窗。
   */
  workingSince: number | null;
}

/** 卡片供片服务(单例装配见 cindy-brain/index.ts)。 */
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

  /** working 跨调用窗口是否仍有效(固定起点,封顶 WORKING_WINDOW)。 */
  private isWorkingActive(entry: CallEntry, now: number): boolean {
    return entry.workingSince !== null && now - entry.workingSince <= GHOST_CARD_WORKING_WINDOW_MS;
  }

  /** 懒清扫:宽限窗过期的完结单移除(体量 = in-flight + 宽限窗内,天然很小)。 */
  private sweep(): void {
    const now = this.now();
    if (now - this.lastSweepAt < SWEEP_MIN_INTERVAL_MS) return;
    this.lastSweepAt = now;
    for (const [callId, entry] of this.calls) {
      // working 跨调用窗口内(生成类流程钉在提交卡位持续供片):不回收。
      if (this.isWorkingActive(entry, now)) continue;
      // 重开态(交互卡):窗外回收,不看 settledAt(已被重开归 null)。
      if (entry.reopenedAt !== null) {
        if (now - entry.reopenedAt > GHOST_CARD_REOPEN_WINDOW_MS) this.calls.delete(callId);
        continue;
      }
      if (entry.settledAt !== null && now - entry.settledAt > GRACE_MS) {
        // 新流程回执可能晚于交卷：在回执宽限窗内保留条目，否则回执会变成
        // unknown-call，历史里就少一张结果。
        const flow = entry.mekaFlow;
        if (flow && flow.parsed.ui.phase !== 'receipt' &&
            now - entry.settledAt <= MEKA_FLOW_RECEIPT_GRACE_MS) continue;
        this.calls.delete(callId);
      }
    }
  }

  /** 派发 tool-call 前登记(callId 由调用方铸造,与管子下行同值)。 */
  registerCall(
    callId: string,
    info: {
      ghostId: string;
      logicalGhostId?: string;
      /** 被调用的插件工具名；networkSlot 据此判断是否带 MCP Apps 手册头。 */
      tool?: string;
      mekaSubmitModelCall?: boolean;
      mekaSubmitResume?: { runId: string; checkpoint: string };
      toolUseId: string | null;
      startupToolName?: string;
      sessionId: string | null;
      sessionInstanceId?: string;
      /** SSH remote host；本地会话显式传 null，未知时省略并 fail closed。 */
      remoteHostId?: string | null;
      /** 脚本通道调用方传入 schedule.workingDir;普通会话调用省略。 */
      scriptWorkdir?: string | null;
      /** 脚本通道调用方传入脚本声明的 out_file(唯一可写相对路径);无写窗时省略。 */
      scriptWritePath?: string | null;
      /** 脚本通道调用方传 'script';缺省 'session'(会话内 ghost_call)。 */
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

  /**
   * 交卷后调用;返回"该单是否收到过 ≥1 版卡"(决定 xdt_card_id 注入)。
   * 条目保留 GRACE_MS 供晚到版,之后由懒清扫回收。
   */
  finalizeCall(callId: string): boolean {
    const entry = this.calls.get(callId);
    if (!entry) return false;
    entry.settledAt = this.now();
    entry.lastMekaSubmitPoster = undefined;
    const flow = entry.mekaFlow;
    if (flow && flow.parsed.ui.phase === 'user' && !flow.suspended) {
      // 正在等人时工具调用却结束了：卡面不能继续假装可操作。
      // （phase:agent 是插件主动把控制权交回 Agent，工具结算属于正常接力，不墓碑化。）
      flow.suspended = true;
      flow.pendingAction = undefined;
      this.broadcastMekaFlow(entry);
    }
    return entry.hasCard;
  }

  /** 当前流程卡的渲染视图（若有新流程）。 */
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
    }).finally(() => this.pendingWrites.delete(pending));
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
      // 新流程：只有“等待用户操作”的那一刻可读文件清单；其余一律不暴露。
      if (entry.settledAt !== null || flow.suspended || flow.pendingAction ||
          flow.parsed.ui.phase !== 'user' || flow.parsed.ui.body.kind !== 'scope' ||
          !flow.parsed.scope || !flow.scopeOwnerCurrent?.()) return null;
      return flow.parsed.scope;
    }
    const scope = entry.mekaSubmitScope;
    if (!scope || !scope.ownerCurrent()) return null;
    return scope.value;
  }

  /** 新流程 runId（index 生成确认票据时取用）。 */
  mekaFlowRunId(callId: string): string | undefined {
    return this.calls.get(callId)?.mekaFlow?.parsed.ui.runId;
  }

  /**
   * 新流程动作的宿主校验与乐观收起。
   *
   * 只有 `phase:user`、动作在当前列表、动作修订等于当前接受版本、调用仍在途时才
   * 返回；`record()` 在投递成功后调用（消费这次点击），`revert()` 用于失败回滚。
   */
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

  /** 该单最新一版卡片是否声明排到本轮末尾。 */
  isTurnEnd(callId: string): boolean {
    return this.calls.get(callId)?.turnEnd === true;
  }

  /** 该单当前是否已有卡(finalize 前后皆可查)。 */
  hasCard(callId: string): boolean {
    return this.calls.get(callId)?.hasCard ?? false;
  }

  async flushWrites(): Promise<void> { await Promise.all(this.pendingWrites.keys()); }

  /**
   * 内存归属查询(in-flight + 宽限窗内):callId → ghostId,查无 null。
   * 交互卡 card-action 派发用它快查;窗口外(settle 久 / 重启后)由持久卡库
   * 兜底(cardStoreDb.getGhostCard)。 */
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

  /**
   * 内存条目全息查询(card-action 派发用):除归属外带出 sessionId——
   * 铸衍生卡位(spawnCallId)登记时要续上会话归属,历史回放才能按会话
   * 捞回衍生卡。查无 null(由持久卡库兜底)。fs 槽 workdir 档也经它反查
   * (含 scriptWorkdir——脚本通道的落盘根)。
   */
  callInfoOf(callId: string): { ghostId: string; sessionId: string | null; scriptWorkdir: string | null } | null {
    const e = this.calls.get(callId);
    return e ? { ghostId: e.ghostId, sessionId: e.sessionId, scriptWorkdir: e.scriptWorkdir } : null;
  }

  /**
   * 严格在途查询(workspace 槽的上下文凭证、fs 槽脚本通道的写盘授权用):
   * 仅当该单已登记、未交卷(settledAt 为 null)且非重开态时返回归属。
   * 宽限窗/重开窗/working 窗都是卡片供片语义,不能让 callId 在工具调用
   * 结束后继续充当"目录授权上下文"——否则插件记住一个旧 callId 就能跨
   * 调用复用当时会话的 workdir 自动放行。
   */
  inFlightCallInfoOf(callId: string): { ghostId: string; sessionId: string | null; sessionInstanceId?: string; remoteHostId: string | null | undefined; scriptWorkdir: string | null; scriptWritePath: string | null; channel: 'session' | 'script'; tool?: string } | null {
    const e = this.calls.get(callId);
    if (!e || e.settledAt !== null || e.reopenedAt !== null) return null;
    return { ghostId: e.ghostId, sessionId: e.sessionId, ...(e.sessionInstanceId ? { sessionInstanceId: e.sessionInstanceId } : {}), remoteHostId: e.remoteHostId, scriptWorkdir: e.scriptWorkdir, scriptWritePath: e.scriptWritePath, channel: e.channel, ...(e.tool !== undefined ? { tool: e.tool } : {}) };
  }

  /** An active tool may update its own earlier card in the same task. */
  reopenForTool(sender: string, callId: string, sourceCallId: string, target: { ghostId: string; sessionId: string | null }): boolean {
    const source = this.inFlightCallInfoOf(sourceCallId);
    if (!source || source.ghostId !== sender || target.ghostId !== sender ||
        source.channel !== 'session' || !source.sessionId || source.sessionId !== target.sessionId) return false;
    this.reopenForAction(callId, target);
    return true;
  }

  /**
   * 交互卡按钮被点后重开卡片更新窗口(card-action 派发前调,由 dispatcher 接线)。
   * 让意识在卡片结算很久后 / 重启后仍能 card-update 换新卡:
   * - 条目还在(内存命中):归 in-flight(settledAt=null),盖上重开时刻;
   * - 条目已被清扫(settle 久 / 重启):按持久卡库查到的归属重建条目
   *   (sessionId 用持久值,续上历史会话归属,避免换卡把 sessionId 覆盖成 null)。
   * 窗内 card-update 自由通过,窗外由懒清扫按 GHOST_CARD_REOPEN_WINDOW_MS 回收。
   */
  reopenForAction(callId: string, info: { ghostId: string; sessionId: string | null }): void {
    this.sweep();
    const now = this.now();
    const existing = this.calls.get(callId);
    if (existing) {
      const flow = existing.mekaFlow;
      if (flow) {
        // 声明式流程卡的动作不需要“重开更新窗口”：在途等待时保持原条目即可；
        // 工具已结束 / 墓碑 / 回执一律不复活（旧卡动作链的 reopen 语义不适用于新流程）。
        if (existing.settledAt !== null || flow.suspended || flow.parsed.ui.phase !== 'user') return;
        existing.lastAcceptedAt = null;
        return;
      }
      existing.settledAt = null;
      existing.reopenedAt = now;
      // A trusted click starts a new operation. Its immediate result must not
      // be discarded by the previous operation's update interval.
      existing.lastAcceptedAt = null;
      return;
    }
    this.calls.set(callId, {
      ghostId: info.ghostId,
      toolUseId: null,
      sessionId: info.sessionId,
      remoteHostId: undefined,
      // 交互卡重开只发生在会话通道(脚本通道条目拒供片,无卡可点)。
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

  /**
   * 管子 card-update 分支主体。senderGhostId 由主机按 webContents 反查,
   * 不信自报。返回值仅供日志/测试;IPC 层对沙箱恒回 { ok: true }。
   */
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
    // v 是意识声明的卡片形态:1=海报(默认省略),2=交互卡(带 data-ghost-action 按钮)。
    // 渲染/净化对 v1/v2 无差别处理(放行按钮的闸是净化器不是 v),v 仅作意图声明 + 落库遥测。
    if (p.v !== undefined && p.v !== 1 && p.v !== 2) return reject('bad-version');
    const cardVersion = p.v === 2 ? 2 : 1;
    // state 是后台活动声明(card-action 干活场景):working/done,缺省 null。
    if (p.state !== undefined && p.state !== 'working' && p.state !== 'done') {
      return reject('bad-state');
    }
    const activityState = p.state === 'working' || p.state === 'done' ? p.state : null;
    // supersededBy: the card the plugin moved this one to. Only the active call that reopened this card
    // (sourceCallId, verified before this handler) may name itself; views then hide this card.
    if (p.supersededBy !== undefined && (hostMail || typeof p.supersededBy !== 'string' ||
        p.supersededBy !== p.sourceCallId || p.supersededBy === p.callId || !/^[A-Za-z0-9_:.-]{1,128}$/.test(p.supersededBy))) {
      return reject('bad-superseded-by', { callId: p.callId });
    }
    const supersededBy = typeof p.supersededBy === 'string' ? p.supersededBy : undefined;

    const entry = this.calls.get(p.callId);
    if (!entry) return reject('unknown-call', { callId: p.callId });
    if (entry.ghostId !== senderGhostId) {
      // 拿着别人的单号供片:归属验身失败(与 pipeDispatcher"不是你的卷子"同款)。
      return reject('not-owner', { callId: p.callId, owner: entry.ghostId });
    }
    // 脚本通道(broker 直调,无会话)条目:sessionId/toolUseId 均无锚,broadcast
    // 出去是孤儿卡——供片语义不成立,直接拒(fs 落盘反查不受影响)。判据用显式
    // channel 字段:workingDir 空白(scriptWorkdir null)的脚本条目同样拒。
    if (entry.channel === 'script') return reject('script-call-no-card', { callId: p.callId });
    if (!hostMail && !this.deps.hasCardSlot(senderGhostId)) return reject('no-card-slot');
    const restored = entry.reopenedAt !== null && restoredMekaSubmit?.ghostId === senderGhostId &&
      restoredMekaSubmit.sessionId === entry.sessionId ? readMekaSubmitCard(restoredMekaSubmit.html) : undefined;
    const mekaSubmit = !hostMail ? (entry.mekaSubmit ?? restored) : undefined;
    if (restoredMekaSubmit !== undefined) entry.mekaSubmitRestoreChecked = true;

    // 声明式流程卡：只有 meka-submit 的真实 submit 调用、且由 index 明确放行时才接受。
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
      // 交卷后只允许回执（历史用）；活跃卡不能借宽限窗复活。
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
    // working 跨调用窗口内豁免 too-late(生成类流程:提交调用的卡位由后续
    // 轮询调用持续刷进度);窗口自首个 working 版本起固定封顶,不滑动。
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
      // 限速静默丢(首版免罚):意识狂刷不惊动 UI,也不给它节奏反馈。
      return reject('rate-limited', { callId: p.callId });
    }

    const heightRaw = typeof p.height === 'number' && Number.isFinite(p.height)
      ? Math.round(p.height)
      : GHOST_CARD_HEIGHT_DEFAULT;
    const height = Math.min(GHOST_CARD_HEIGHT_MAX, Math.max(GHOST_CARD_HEIGHT_MIN, heightRaw));

    // Host mail HTML is rendered only from validated structured data. Preserve
    // its private identity marker; plugin-authored HTML never gets this path.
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
    // working 窗口记账:首个 working 开窗(固定起点),done 关窗(回到
    // settle 宽限语义,后续更新按旧规则判 too-late)。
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
        // 新世代卡片不复用上一张卡的 lastAction：否则下一张卡的 prepare 动作会被
        // 误判成「上一世代已消费」而 stale（多步流程从第二步起全部点不动）。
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
    // 落库失败不阻断推送:活卡先见,历史回放缺卡由 renderer missing 降级兜底。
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
    // 会话呼吸链路:重开态(card-action 后台干活)或显式声明了 state 的供片
    // 上报——未声明 state 的普通 tool-call 供片不报(会话本就有真实 turn
    // 运行态,重复上报只添乱)。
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
