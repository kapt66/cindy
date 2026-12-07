/**
 * ghostSessionActivity.ts — 意识后台活动 → 会话运行呼吸信号(卡片交互 v2 配套)。
 * ---------------------------------------------------------------------------
 * 背景:card-action(交互卡按钮点击)是 fire-and-forget 的后台干活,不经过
 * LLM turn,makerChatStore 的 isRunning 永远不亮——用户完全看不出"意识还在
 * 干活/干完了"。本跟踪器补上这条信号:
 *
 *   开始 = card-action 派发成功(dispatcher 接线,主机侧确定性动作);
 *   保持 = 该卡位后续 card-update(state:'working' 或未声明)刷新 TTL;
 *   结束 = card-update 声明 state:'done',或下面三条**宿主侧兜底结论**
 *          (意识不配合 / 崩了也不会永远呼吸):
 *            · 点击后没有后续(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS):用户点完
 *              按钮后 120s 内既没有 working 续期也没有 done——插件处理完但不供卡 /
 *              抛错 / 悄悄结束,宿主判定这次点击已经结束;
 *            · TTL 静默超时(GHOST_SESSION_ACTIVITY_TTL_MS):意识不再说话;
 *            · 手势绝对上限(GHOST_SESSION_ACTION_MAX_MS):意识一直声明
 *              working 也不能无限续命——到点由宿主记一条 warn 并广播熄灭。
 *          三条都只走"结束 + 记录",不改变正常 card-update 的收口语义。
 *
 * **宿主自持的等待不算"没有后续"**:插件经 `confirm-request` 弹宿主原生确认框时,
 * 用户看单子想多久都是正常操作。`holdForGhost` / `releaseForGhost` 在确认框期间
 * 挂起"点击后无后续"与静默 TTL(只保留手势绝对上限),关闭后按新时刻重新起算,
 * 否则"确认并提交"这类先弹框再动手的动作会被宿主自己提前收掉忙态。
 *
 * 收口按卡位 key 精确匹配,但插件常把结果画在**自己的 run 内卡位**上(原地更新被点
 * 的那张卡,或换了 cardId),key 对不上时按"同一会话 + 同一意识"兜底收口最早那次
 * 还没供过片的点击——不能让用户看到一直亮着的错误忙态。
 *
 * 以"卡位 key(spawnCallId / callId)"为最小单位、按 sessionId 引用计数:
 * 同会话多个动作并发时,最后一个结束才熄呼吸。0↔1 转变才 broadcast,
 * renderer 侧(ghostSessionActivityStore)按会话 OR 进侧栏呼吸判断。
 *
 * 依赖全注入(规则 14):broadcast / 时钟 / 定时器可替换,单测零 Electron。
 */

import { GHOST_CARD_SPAWN_SEP } from '../../shared/ghost.js';

export interface GhostSessionActivityDeps {
  /** 会话忙闲变化广播(0↔1 转变才调;busy=true 亮呼吸,false 熄)。 */
  broadcast(sessionId: string, busy: boolean): void;
  /** 定时器注入(TTL 兜底;缺省 setTimeout/clearTimeout)。 */
  scheduleTimeout?(fn: () => void, ms: number): unknown;
  cancelTimeout?(handle: unknown): void;
  /** 时钟注入(绝对上限判定;缺省 Date.now)。 */
  now?(): number;
  /**
   * "点击后必须有后续"的窗口(缺省 GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS)。
   * 只有用户手势起的活动受此约束;`begin` 的 `gesture` 选项决定。
   */
  followUpMs?: number;
  log?: {
    debug(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

/**
 * 静默 TTL:key 自上次活动(派发/供片)起超过此时长没有新 card-update 就视为
 * 结束(兜底熄呼吸)。取值要覆盖 mivo 单窗轮询(105s)+ 图片下载 + 余量;
 * 意识按协议发 state:'working' 过程卡会不断续期,长任务不受此限。
 */
export const GHOST_SESSION_ACTIVITY_TTL_MS = 180_000;

/**
 * 一次点击后台活动的绝对上限(自点击派发起算,固定不滑动)。
 *
 * 静默 TTL 只覆盖"意识不再说话";可 `state:'working'` 的过程卡会一直续期
 * (卡位的跨调用更新窗口本身可开到 GHOST_CARD_WORKING_WINDOW_MS=30min),于是
 * **插件动作 handler 抛错后没人再收口、卡却仍声明 working** 时,会话侧栏会一直
 * 显示"进行中"——用户看到的就是卡住,只能重启。这里给"一次用户手势起的活动"
 * 一个固定终点:到点宿主主动结束、记一条 warn(结论)并广播一次 busy=false,
 * 不依赖意识配合。
 *
 * 取值(10min):远大于任何正常卡片动作的首版卡延迟,又小于卡位 working 窗口,
 * 因此正常工作只受静默 TTL 约束,不会被这条上限提前熄灭。
 */
export const GHOST_SESSION_ACTION_MAX_MS = 600_000;

/**
 * 点击后"插件必须给出后续"的窗口:自 card-action 派发起算,每次被接受的供片续期。
 *
 * 覆盖的现象(2026-11-30 真机):插件动作内部已经处理完(「先不提交」立刻结束本次
 * 提交并回一张 state:'done' 的卡),但那张 done 卡落在**插件自己的 run 内卡位**上、
 * 与点击时的卡位 key 对不上,宿主既收不到精确匹配的 done、也收不到下一次 working,
 * 于是一次点击把会话挂到静默 TTL(180s)甚至手势上限(600s)才熄——用户看到的就是
 * "插件明明说已取消,会话还在进行中"。
 *
 * 取值(120s):正常但**慢**的动作也可能几十秒不供片(用户被插件弹的角度不同、网络
 * 慢、生成类轮询的间隔),窗口太短会提前熄忙态;120s 仍短于静默 TTL,且插件每次
 * working / 原地更新都会续期,长任务不受此限。宿主自持的等待(确认框)另由
 * `holdForGhost` 挂起,不占这个窗口。
 */
export const GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS = 120_000;

/** `begin` 的附加事实(都可选,老调用点零改动)。 */
export interface GhostSessionActivityStartOptions {
  /**
   * 这次活动所属意识。按会话兜底收口时用它避免误伤同会话里其它插件的活动。
   */
  ghostId?: string;
  /**
   * 这次 begin 来自真实用户手势(card-action 投递成功):武装"点击后必须有后续"
   * 的短期看门狗。`noteCardUpdate` 的补开语义不传,避免把普通供片当手势。
   */
  gesture?: boolean;
}

interface ActivityEntry {
  sessionId: string;
  /** 起这次活动的意识(按会话兜底收口 / 供片续期时用;未知则不做意识过滤)。 */
  ghostId?: string;
  timer: unknown;
  /** 该卡位自己收到过 card-update(意识把结果画在了这张衍生卡上)。 */
  updated?: boolean;
  /** 这次活动的绝对终点(点击时刻 + GHOST_SESSION_ACTION_MAX_MS);续期不得越过。 */
  deadlineAt: number;
  /**
   * 手势活动专用:插件必须在此刻前给出这次点击的后续供片(working / done / 原地
   * 更新),否则宿主判定这次点击已经结束。非手势活动为 null(只受 TTL 与上限约束)。
   */
  followUpAt: number | null;
}

/** 意识后台活动跟踪器(单例装配见 cindy-brain/index.ts)。 */
export class GhostSessionActivityTracker {
  private readonly entries = new Map<string, ActivityEntry>();
  private readonly sessionKeys = new Map<string, Set<string>>();
  /**
   * 宿主自持等待的挂起计数(按意识实例;0/缺省 = 正常计时)。典型来源:插件经
   * `confirm-request` 弹宿主原生确认框——用户在框上停留多久都不算"插件没后续"。
   */
  private readonly holds = new Map<string, number>();

  constructor(private readonly deps: GhostSessionActivityDeps) {}

  private schedule(fn: () => void, ms: number): unknown {
    return this.deps.scheduleTimeout ? this.deps.scheduleTimeout(fn, ms) : setTimeout(fn, ms);
  }

  private cancel(handle: unknown): void {
    if (this.deps.cancelTimeout) this.deps.cancelTimeout(handle);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  /** 某会话当前是否有在途的意识后台活动。 */
  isSessionBusy(sessionId: string): boolean {
    return (this.sessionKeys.get(sessionId)?.size ?? 0) > 0;
  }

  /**
   * 是否有**任意**会话存在在途的意识后台活动。
   *
   * 给「这个破坏性动作会不会打断正在干的活」这类全局判定用(如更新重启前的阻断探针)——
   * 那些调用方没有 sessionId 可传,而 renderer 侧的 ghostSessionActivityStore 只靠 0↔1
   * 推送累积集合、没有全量快照通道,首次订阅时拿不到已在跑的活动,不能作为权威来源。
   */
  anySessionBusy(): boolean {
    for (const keys of this.sessionKeys.values()) {
      if (keys.size > 0) return true;
    }
    return false;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private followUpMs(): number {
    return this.deps.followUpMs ?? GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS;
  }

  private isHeld(entry: ActivityEntry): boolean {
    return entry.ghostId !== undefined && (this.holds.get(entry.ghostId) ?? 0) > 0;
  }

  /**
   * 挂起某个意识的手势兜底计时(宿主自持的等待,典型:`confirm-request` 弹宿主
   * 原生确认框——用户看确认单想多久都算正常操作,不是"插件没有后续")。
   *
   * 挂起期间"点击后无后续"与静默 TTL 都不结算,只保留手势绝对上限;可嵌套(计数),
   * 必须与 `releaseForGhost` 成对调用。释放时按新时刻重起 followUp 窗口——宿主自己
   * 让人等的这段时间不能算到插件头上。
   */
  holdForGhost(ghostId: string, reason?: string): void {
    const count = (this.holds.get(ghostId) ?? 0) + 1;
    this.holds.set(ghostId, count);
    if (count > 1) return;
    this.deps.log?.debug('ghost session activity: held', { ghostId, ...(reason ? { reason } : {}) });
    this.rearmGhostEntries(ghostId, false);
  }

  /** 释放 `holdForGhost`(宿主自持等待结束);按新时刻恢复 followUp / TTL 计时。 */
  releaseForGhost(ghostId: string): void {
    const count = this.holds.get(ghostId) ?? 0;
    if (count === 0) return;
    if (count > 1) {
      this.holds.set(ghostId, count - 1);
      return;
    }
    this.holds.delete(ghostId);
    this.deps.log?.debug('ghost session activity: released', { ghostId });
    this.rearmGhostEntries(ghostId, true);
  }

  /** 重新武装该意识名下的活动(挂起/释放时用)。`resume` = 释放后重起 followUp 窗口。 */
  private rearmGhostEntries(ghostId: string, resume: boolean): void {
    for (const [key, entry] of this.entries) {
      if (entry.ghostId !== ghostId) continue;
      if (resume && entry.followUpAt !== null) entry.followUpAt = this.now() + this.followUpMs();
      this.cancel(entry.timer);
      entry.timer = this.armTtl(key);
    }
  }

  hasActivityForRuntime(runtimeId: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.ghostId === runtimeId) return true;
    }
    return false;
  }

  /**
   * 活动开始(card-action 派发成功时调;key = 衍生卡位 spawnCallId,兜底原
   * callId)。同 key 重复 begin 只续 TTL,不重复计数;绝对终点不因续期后移。
   * 手势起(卡片按钮点击)传 `gesture: true`,额外交警"点击后没有后续"的超时。
   */
  begin(key: string, sessionId: string, start?: GhostSessionActivityStartOptions | string): void {
    const options = typeof start === 'string' ? { ghostId: start } : start;
    const existing = this.entries.get(key);
    if (existing) {
      this.cancel(existing.timer);
      if (options?.ghostId !== undefined) existing.ghostId = options.ghostId;
      if (options?.gesture) existing.followUpAt = this.now() + this.followUpMs();
      existing.timer = this.armTtl(key);
      return;
    }
    const entry: ActivityEntry = {
      sessionId,
      ...(options?.ghostId !== undefined ? { ghostId: options.ghostId } : {}),
      timer: undefined,
      deadlineAt: this.now() + GHOST_SESSION_ACTION_MAX_MS,
      followUpAt: options?.gesture ? this.now() + this.followUpMs() : null,
    };
    // 先入表再武装定时器:armTtl 要能读到本条目的绝对终点。
    this.entries.set(key, entry);
    entry.timer = this.armTtl(key);
    let keys = this.sessionKeys.get(sessionId);
    if (!keys) {
      keys = new Set();
      this.sessionKeys.set(sessionId, keys);
    }
    keys.add(key);
    if (keys.size === 1) {
      this.deps.log?.debug('ghost session activity: busy', { sessionId, key });
      this.deps.broadcast(sessionId, true);
    }
  }

  /**
   * 该卡位收到一版被接受的 card-update(cardService.onActivity 接线,仅重开态):
   * - state 'done' → 本次活动结束(精确 key → 被点的根卡 → 同会话同意识兜底);
   * - state 'working' → 续 TTL;没跟踪过则补开(TTL 已过期 / 重启后仍在干活);
   * - 未声明(null)→ 只给已跟踪的 key 续 TTL(不凭空点亮,避免误报)。
   *
   * 任何供片都同时续上"同一张卡 / 同一会话同一意识"里由点击起的活动:插件多数
   * 直接原地更新被点的那张卡(不供衍生卡位),那正是这次点击的后续。
   */
  noteCardUpdate(
    key: string,
    sessionId: string | null,
    state: 'working' | 'done' | null,
    ghostId?: string,
  ): void {
    if (state === 'done') {
      // 精确 key 与被点根卡原地回应的点击**都要**试:根卡自己也可能被 working 供片
      // 跟踪过(先前 noteCardUpdate 补开),不能因为收口了根卡就漏掉那次点击。
      const exactIsClick = this.entries.get(key)?.followUpAt != null;
      this.end(key);
      const closedInPlace = this.endClicksAnsweredInPlace(key);
      // 这次 done 已经回应了一次点击(精确命中手势卡位 / 收口了根卡下的点击)即止。
      if (exactIsClick || closedInPlace) return;
      // key 是宿主发的衍生卡位却查无 = 已收口过的旧点击,不再按会话猜。
      if (key.includes(GHOST_CARD_SPAWN_SEP)) return;
      // done 落在插件自己 run 内卡位(典型:先在那张卡上发过 working,再发 done),
      // 与点击卡位无关:按"会话 + 意识"兜底收口被点那张卡上的点击。
      this.endEarliestUnansweredInSession(sessionId, ghostId);
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      existing.updated = true;
      this.renew(key, existing);
    } else if (state === 'working' && sessionId) {
      this.begin(key, sessionId, ghostId === undefined ? undefined : { ghostId });
      const entry = this.entries.get(key);
      if (entry) entry.updated = true;
    }
    this.renewFollowingClicks(key, sessionId, ghostId);
  }

  /** 续一次活动(取消旧定时器、按当前时刻重算 TTL / 点击后续窗口、重新武装)。 */
  private renew(key: string, entry: ActivityEntry): void {
    this.cancel(entry.timer);
    if (entry.followUpAt !== null) entry.followUpAt = this.now() + this.followUpMs();
    entry.timer = this.armTtl(key);
  }

  /**
   * 一版供片到手,续上"属于这次点击"的其它活动:
   * - 同一张卡:key 是被点的根卡,跟踪的是它下面的衍生卡位(插件原地更新);
   * - 同一会话 + 同一意识:插件换了 run 内卡位(真机上 done 卡常落在自己的 cardId 上,
   *   与点击时宿主给的卡位对不上),否则这次点击会在插件每一步都还在动的时候提前熄。
   */
  private renewFollowingClicks(
    updatedKey: string,
    sessionId: string | null,
    ghostId?: string,
  ): void {
    const sameCardPrefix = updatedKey + GHOST_CARD_SPAWN_SEP;
    for (const [key, entry] of this.entries) {
      if (key === updatedKey) continue;
      const sameCard = key.startsWith(sameCardPrefix);
      const sameOwner = sessionId !== null && entry.sessionId === sessionId
        && (ghostId === undefined || entry.ghostId === undefined || entry.ghostId === ghostId);
      if (sameCard || sameOwner) this.renew(key, entry);
    }
  }

  /**
   * done 的 callId 与这次点击的卡位对不上时(插件把 done 画在自己 run 内的卡位上):
   * 按"同一会话 + 同一意识"收口最早那次还没供过片的点击。语义与 done 的"一次答复
   * 只回应一次点击"一致;并发动作里已经给衍生卡供过片的不受影响,最坏等它自己的
   * done / 点击后续超时。只动忙闲信号,不改变任何卡片语义。
   */
  private endEarliestUnansweredInSession(sessionId: string | null, ghostId?: string): void {
    if (!sessionId) return;
    for (const [key, entry] of this.entries) {
      // 只收口"点击起、还没收到自己那版卡"的活动(followUpAt 非 null = 手势起)。
      if (entry.sessionId !== sessionId || entry.updated || entry.followUpAt === null) continue;
      if (ghostId !== undefined && entry.ghostId !== undefined && entry.ghostId !== ghostId) continue;
      this.deps.log?.warn('ghost session activity: done closed session activity', {
        key,
        sessionId,
        ...(ghostId !== undefined ? { ghostId } : {}),
      });
      this.end(key);
      return;
    }
  }

  /**
   * 宿主已确证"这次点击的后台动作失败了"(插件在动作里发起的宿主代调被拒/抛错,
   * 典型:卡片「确认并提交」里的 `executor-request` 返回结构化失败):立刻收口并
   * 记一条结论,不让会话干等到 TTL/上限。
   *
   * 只影响 UI 忙闲信号:插件若随后继续干活(重试、转向模型或给出新卡),
   * 后续 `state:'working'` 供片会按 noteCardUpdate 的补开语义重新点亮。
   * key 为衍生卡位时精确结束;为根 callId 时按既有"一次答复只回应一次点击"
   * 语义结束最早那次还没供过片的点击(与 done 同规则,已供片的点击继续等它自己收口)。
   */
  noteCardActionFailed(key: string): void {
    const entry = this.entries.get(key);
    if (entry) {
      this.deps.log?.warn('ghost session activity: card action failed', {
        key,
        sessionId: entry.sessionId,
      });
      this.end(key);
      return;
    }
    this.endClicksAnsweredInPlace(key);
  }

  /**
   * 意识回应点击时原地换了被点的根卡、没给衍生卡位供片:根卡的 done 也就结束了
   * 这次点击,否则会话要白白呼吸到 TTL。已经给衍生卡供过片的点击照旧等它自己的 done。
   * 一次 done 只回应一次点击(最早的那次):同一张根卡上并发的另一个动作还在干活,
   * 不能因此被一并结束而让会话提前熄灭;多答复的那次最坏等到 TTL。
   * 返回值:这次 done 是否收口了一次点击(没有则交给按会话归属的兜底)。
   */
  private endClicksAnsweredInPlace(rootKey: string): boolean {
    if (rootKey.includes(GHOST_CARD_SPAWN_SEP)) return false;
    const prefix = rootKey + GHOST_CARD_SPAWN_SEP;
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix) && !entry.updated) {
        this.end(key);
        return true;
      }
    }
    return false;
  }

  /** 活动结束(done 声明 / 点击后无后续 / TTL 静默超时 / 手势绝对上限):引用计数归零才熄该会话的呼吸。 */
  end(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.cancel(entry.timer);
    this.entries.delete(key);
    const keys = this.sessionKeys.get(entry.sessionId);
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) {
        this.sessionKeys.delete(entry.sessionId);
        this.deps.log?.debug('ghost session activity: idle', { sessionId: entry.sessionId, key });
        this.deps.broadcast(entry.sessionId, false);
      }
    }
    return true;
  }

  private armTtl(key: string): unknown {
    // 三条宿主侧终点取先到者:点击后无后续 < 静默 TTL < 手势绝对上限。意识不配合
    // (动作 handler 抛错、逻辑页卡死)时前面的收口;意识一直声明 working 时由绝对
    // 终点收口,续期不得后移。挂起(宿主自持等待)期间只看绝对上限。
    const entry = this.entries.get(key);
    const ttlAt = this.now() + GHOST_SESSION_ACTIVITY_TTL_MS;
    const at = !entry
      ? ttlAt
      : this.isHeld(entry)
        ? entry.deadlineAt
        : Math.min(ttlAt, entry.deadlineAt, entry.followUpAt ?? Number.POSITIVE_INFINITY);
    return this.schedule(() => {
      const current = this.entries.get(key);
      if (!current) return;
      const firedAt = this.now();
      const held = this.isHeld(current);
      if (held && firedAt < current.deadlineAt) {
        // 宿主自持等待(确认框)期间不结算"没有后续"与静默 TTL:重新武装,等 release。
        current.timer = this.armTtl(key);
        return;
      }
      if (!held && current.followUpAt !== null && firedAt >= current.followUpAt) {
        // 结论:用户点完按钮后插件再没给过后续——这次点击已经结束(不是等意识配合)。
        this.deps.log?.warn('ghost session activity: card action no follow-up', {
          key,
          sessionId: current.sessionId,
          afterMs: this.followUpMs(),
        });
      } else if (firedAt >= current.deadlineAt) {
        // 结论:这次点击起的后台活动超时,宿主主动结束(不是等意识配合)。
        this.deps.log?.warn('ghost session activity: card action deadline exceeded', {
          key,
          sessionId: current.sessionId,
          elapsedMs: firedAt - (current.deadlineAt - GHOST_SESSION_ACTION_MAX_MS),
        });
      } else {
        this.deps.log?.warn('ghost session activity: ttl expired', { key });
      }
      this.end(key);
    }, Math.max(0, at - this.now()));
  }
}
