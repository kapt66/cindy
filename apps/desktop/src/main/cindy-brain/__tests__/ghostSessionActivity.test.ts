/**
 * ghostSessionActivity.test.ts — 意识后台活动跟踪器单测(纯 DI,假时钟/假定时器)。
 * 覆盖:begin/end 的 0↔1 广播、同会话多 key 引用计数、noteCardUpdate 的
 * working 续期 / done 收口 / 未跟踪 working 补开 / 未跟踪 null 不点亮、
 * TTL 静默超时兜底、手势绝对上限兜底(working 续期不得越过)、同 key 重复 begin
 * 不重复广播、卡片动作失败立即收口。
 * 2026-11-30 真机(卡片动作明明结束、会话仍显示进行中)后的两条兜底:
 * 点击后 120s 无续期/无 done 自动收口、done 的 callId 对不上时按会话 + 意识收口;
 * 宿主自持的确认框打开期间挂起这两条计时(holdForGhost / releaseForGhost)。
 */

import { describe, expect, it, vi } from 'vitest';

import {
  GHOST_SESSION_ACTION_MAX_MS,
  GHOST_SESSION_ACTIVITY_TTL_MS,
  GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS,
  GhostSessionActivityTracker,
} from '../ghostSessionActivity';

/** 手动可控的定时器池:fire(n) 触发第 n 次 schedule 的回调(未取消时)。 */
function makeTracker(followUpMs?: number) {
  const broadcast = vi.fn();
  const warn = vi.fn();
  const debug = vi.fn();
  const timers = new Map<number, () => void>();
  const delays = new Map<number, number>();
  let seq = 0;
  let nowMs = 0;
  const tracker = new GhostSessionActivityTracker({
    broadcast,
    ...(followUpMs === undefined ? {} : { followUpMs }),
    now: () => nowMs,
    scheduleTimeout: (fn, ms) => {
      seq += 1;
      timers.set(seq, fn);
      delays.set(seq, ms);
      return seq;
    },
    cancelTimeout: (handle) => {
      timers.delete(handle as number);
    },
    log: { debug, warn },
  });
  return {
    tracker,
    broadcast,
    warn,
    advance: (ms: number) => {
      nowMs += ms;
    },
    fire: (handle: number) => {
      const fn = timers.get(handle);
      timers.delete(handle);
      fn?.();
    },
    delayOf: (handle: number) => delays.get(handle),
    pendingTimerIds: () => [...timers.keys()],
  };
}

describe('GhostSessionActivityTracker', () => {
  it('begin → busy 广播一次;done 收口 → idle 广播一次', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.begin('k1', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith('s1', true);
    expect(tracker.isSessionBusy('s1')).toBe(true);

    tracker.noteCardUpdate('k1', 's1', 'done');
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    expect(tracker.isSessionBusy('s1')).toBe(false);
  });

  it('keeps only the runtime owning an active card busy until the card ends or expires', () => {
    const { tracker, fire, pendingTimerIds } = makeTracker();
    tracker.begin('action', 'session', 'org--plugin');
    tracker.noteCardUpdate('other', 'session', 'working', 'other-plugin');

    expect(tracker.hasActivityForRuntime('org--plugin')).toBe(true);
    expect(tracker.hasActivityForRuntime('plugin')).toBe(false);
    tracker.noteCardUpdate('action', 'session', 'done', 'org--plugin');
    expect(tracker.hasActivityForRuntime('org--plugin')).toBe(false);
    expect(tracker.hasActivityForRuntime('other-plugin')).toBe(true);
    fire(pendingTimerIds()[0]!);
    expect(tracker.hasActivityForRuntime('other-plugin')).toBe(false);
  });

  it('同会话多 key 引用计数:最后一个结束才熄', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.begin('k1', 's1');
    tracker.begin('k2', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1); // 0→1 只广播一次

    tracker.end('k1');
    expect(broadcast).toHaveBeenCalledTimes(1); // 还剩 k2,不熄
    tracker.end('k2');
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
  });

  it('同 key 重复 begin 只续期,不重复计数/广播;end 幂等', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.begin('k1', 's1');
    tracker.begin('k1', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1);
    tracker.end('k1');
    tracker.end('k1');
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('noteCardUpdate:working 续期(换新 TTL 定时器);null 只给已跟踪 key 续期', () => {
    const { tracker, fire, pendingTimerIds, broadcast } = makeTracker();
    tracker.begin('k1', 's1');
    const [t1] = pendingTimerIds();
    tracker.noteCardUpdate('k1', 's1', 'working');
    // 旧定时器已被取消:触发它不产生任何效果。
    fire(t1);
    expect(tracker.isSessionBusy('s1')).toBe(true);

    tracker.noteCardUpdate('k1', null, null); // 未声明 state 也续期
    expect(tracker.isSessionBusy('s1')).toBe(true);

    // 未跟踪 key 的 null 更新不点亮。
    tracker.noteCardUpdate('kx', 's2', null);
    expect(tracker.isSessionBusy('s2')).toBe(false);
    expect(broadcast).not.toHaveBeenCalledWith('s2', true);
  });

  it('未跟踪 key 的 working 更新补开(TTL 过期 / 重启后仍在干活)', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.noteCardUpdate('k9', 's9', 'working');
    expect(tracker.isSessionBusy('s9')).toBe(true);
    expect(broadcast).toHaveBeenCalledWith('s9', true);
    // sessionId 查无时不点亮(不知道归谁)。
    tracker.noteCardUpdate('k10', null, 'working');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  // PR 卡片这类状态卡点击后原地换根卡、不长衍生卡:根卡 done 必须熄掉这次点击的呼吸,
  // 否则侧栏任务要白转到 TTL;已经在衍生卡上出结果的点击不受根卡更新影响。
  it('根卡 done 结束原地回应的点击;已给衍生卡供片的点击仍等自己的 done', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.begin('root::sp1', 's1');
    tracker.noteCardUpdate('root', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(false);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);

    tracker.begin('root::sp2', 's1');
    tracker.noteCardUpdate('root::sp2', 's1', 'working');
    tracker.noteCardUpdate('root', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(true);
    tracker.noteCardUpdate('root::sp2', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(false);
  });

  it('同一张根卡上并发的两次点击:一次根卡 done 只结束最早的那次', () => {
    const { tracker } = makeTracker();
    tracker.begin('root::sp1', 's1');
    tracker.begin('root::sp2', 's1');
    tracker.noteCardUpdate('root', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(true);
    tracker.noteCardUpdate('root', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(false);
  });

  it('TTL 静默超时兜底熄呼吸,并记一条可诊断的收口日志', () => {
    const { tracker, broadcast, warn, pendingTimerIds, fire } = makeTracker();
    tracker.begin('k1', 's1');
    const [ttl] = pendingTimerIds();
    fire(ttl);
    expect(tracker.isSessionBusy('s1')).toBe(false);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    expect(warn).toHaveBeenLastCalledWith('ghost session activity: ttl expired', { key: 'k1' });
  });

  // 缺陷(Bug 依据):卡片动作里宿主可见的失败(卡片「确认并提交」的 executor-request
  // 被结构化拒绝)到达宿主管子时,宿主既没有记录也不收口这次点击——插件随后放弃,
  // 不再供卡,会话就一直显示"进行中"直到静默 TTL / 30 分钟 working 窗口。修复:
  // 这个结论一到就收口并留一条 warn;插件若继续干活,后续 working 供片重新点亮。
  it('宿主确证卡片动作失败 → 立即收口这次点击并留下结论日志', () => {
    const { tracker, broadcast, warn } = makeTracker();
    tracker.begin('root::sp1', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1);
    tracker.noteCardActionFailed('root::sp1');
    expect(tracker.isSessionBusy('s1')).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    expect(warn).toHaveBeenLastCalledWith('ghost session activity: card action failed', {
      key: 'root::sp1',
      sessionId: 's1',
    });
  });

  it('失败只带来根 callId 时只收口还没供片的点击,已供片的仍等它自己的 done', () => {
    const { tracker } = makeTracker();
    tracker.begin('root::sp1', 's1');
    tracker.begin('root::sp2', 's1');
    tracker.noteCardUpdate('root::sp2', 's1', 'working');
    tracker.noteCardActionFailed('root');
    expect(tracker.isSessionBusy('s1')).toBe(true); // sp2 已供过片,不因根卡失败被结束
    tracker.noteCardUpdate('root::sp2', 's1', 'done');
    expect(tracker.isSessionBusy('s1')).toBe(false);
  });

  it('失败收口后插件继续声明 working → 重新点亮,失败不误伤后续动作', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.begin('root::sp1', 's1');
    tracker.noteCardActionFailed('root::sp1');
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    tracker.noteCardUpdate('root::sp1', 's1', 'working');
    expect(tracker.isSessionBusy('s1')).toBe(true);
    expect(broadcast).toHaveBeenLastCalledWith('s1', true);
  });

  // 缺陷(Bug 依据):点击起的活动只有"静默 TTL"一条兜底,而 state:'working' 的过程卡
  // 可以把卡位更新窗口开到 30 分钟、每次都续期——插件动作 handler 抛错后再没人收口,
  // 会话侧栏就一直显示进行中(用户只能重启),宿主既不记录也没有结论。修复:手势起的
  // 活动有固定终点,续期不得越过;到点宿主记 warn 并广播一次熄灭。
  it('working 续期不越过手势绝对上限:到点由宿主收口并广播一次 idle', () => {
    const {
      tracker, broadcast, warn, advance, delayOf, fire, pendingTimerIds,
    } = makeTracker();
    expect(GHOST_SESSION_ACTION_MAX_MS).toBeGreaterThan(GHOST_SESSION_ACTIVITY_TTL_MS);
    tracker.begin('k1', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1);

    // 意识每秒都有 working 供片(远密于 TTL):9 分钟内必须一直亮着。
    for (let second = 1; second <= 540; second += 1) {
      advance(1000);
      tracker.noteCardUpdate('k1', 's1', 'working');
    }
    expect(tracker.isSessionBusy('s1')).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    // 续期只能武装"到上限为止"的剩余时间,不能把终点再推一个完整 TTL。
    const [armed] = pendingTimerIds();
    expect(delayOf(armed)).toBe(GHOST_SESSION_ACTION_MAX_MS - 540_000);
    advance(GHOST_SESSION_ACTION_MAX_MS - 540_000);
    fire(armed);

    expect(tracker.isSessionBusy('s1')).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    expect(warn).toHaveBeenCalledWith('ghost session activity: card action deadline exceeded', {
      key: 'k1',
      sessionId: 's1',
      elapsedMs: GHOST_SESSION_ACTION_MAX_MS,
    });
  });

  it('同 key 重复 begin 只续 TTL,不后移手势绝对终点', () => {
    const { tracker, advance, delayOf, pendingTimerIds } = makeTracker();
    tracker.begin('k1', 's1');
    advance(GHOST_SESSION_ACTION_MAX_MS - 60_000);
    tracker.begin('k1', 's1');
    const [armed] = pendingTimerIds();
    expect(delayOf(armed)).toBe(60_000);
    expect(tracker.isSessionBusy('s1')).toBe(true);
  });

  it('未到上限时的续期仍走原静默 TTL(不受新增上限影响)', () => {
    const { tracker, warn, advance, delayOf, pendingTimerIds, fire } = makeTracker();
    tracker.begin('k1', 's1');
    advance(30_000);
    tracker.noteCardUpdate('k1', 's1', 'working');
    const [armed] = pendingTimerIds();
    expect(delayOf(armed)).toBe(GHOST_SESSION_ACTIVITY_TTL_MS);
    advance(GHOST_SESSION_ACTIVITY_TTL_MS);
    fire(armed);
    expect(tracker.isSessionBusy('s1')).toBe(false);
    expect(warn).toHaveBeenLastCalledWith('ghost session activity: ttl expired', { key: 'k1' });
  });

  // ── 2026-11-30 真机:meka-submit 卡片「先不提交」插件内部立刻收口并回了一张
  // state:'done' 的「已取消」卡,会话却一直显示「进行中」。根因两层:
  //   ① 那张 done 卡落在插件自己的 run 内卡位上,与点击时宿主给的卡位 key 对不上,
  //      end(key)/根卡前缀匹配都不成立 → 这次点击没人收口;
  //   ② 只有 180s 静默 TTL 与 600s 手势上限,没有"点击后根本没后续"的短兜底。
  // 修复:点击后 120s 内既没有续期也没有 done → 宿主判定这次点击结束(同
  // noteCardActionFailed 的收口:一次 busy:false 广播 + 结论日志);done 的 key
  // 对不上时按"会话 + 意识"兜底收口最早那次还没供过片的点击。
  describe('点击后无后续 / done 卡 callId 对不上(2026-11-30 真机)', () => {
    it('点击后 120s 无续期、无 done → 自动收口并广播一次 idle', () => {
      const { tracker, broadcast, warn, delayOf, fire, pendingTimerIds, advance } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(broadcast).toHaveBeenLastCalledWith('s1', true);
      const [armed] = pendingTimerIds();
      expect(delayOf(armed)).toBe(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);

      advance(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);
      fire(armed);

      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
      expect(warn).toHaveBeenLastCalledWith('ghost session activity: card action no follow-up', {
        key: 'card-a::sp1',
        sessionId: 's1',
        afterMs: GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS,
      });
    });

    it('兜底窗口可配(默认常量 120s)', () => {
      expect(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS).toBe(120_000);
      const { tracker, delayOf, pendingTimerIds } = makeTracker(5_000);
      tracker.begin('card-a::sp1', 's1', { gesture: true });
      const [armed] = pendingTimerIds();
      expect(delayOf(armed)).toBe(5_000);
    });

    it('期间插件原地更新被点的卡(working 续期)→ 不提前收口', () => {
      const { tracker, broadcast, fire, pendingTimerIds, advance } = makeTracker();
      tracker.begin('root::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      const [firstWindow] = pendingTimerIds();

      // 25s 时插件把被点的那张卡原地改成过程卡(不另起衍生卡):这是这次点击的后续。
      advance(25_000);
      tracker.noteCardUpdate('root', 's1', 'working', 'meka-submit');
      // 原 120s 窗口到点:旧定时器已被续期取消,触发它不能收口。
      advance(5_000);
      fire(firstWindow);

      expect(tracker.isSessionBusy('s1')).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(broadcast).toHaveBeenLastCalledWith('s1', true);
    });

    it('done 卡照常收口:衍生卡位自己的 done 与根卡原地 done 都熄', () => {
      const { tracker, broadcast } = makeTracker();
      tracker.begin('root::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      tracker.noteCardUpdate('root::sp1', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);

      tracker.begin('root::sp2', 's1', { gesture: true, ghostId: 'meka-submit' });
      expect(broadcast).toHaveBeenCalledTimes(3);
      tracker.noteCardUpdate('root', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(4);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);

      // 根卡自己也被 working 供片跟踪过(确认单卡)时,根卡 done 要同时收口那次点击。
      tracker.begin('root::sp3', 's1', { gesture: true, ghostId: 'meka-submit' });
      tracker.noteCardUpdate('root', 's1', 'working', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(5);
      tracker.noteCardUpdate('root', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(6);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    });

    it('done 的 callId 与点击卡位对不上 → 按"会话 + 意识"兜底收口', () => {
      const { tracker, broadcast, warn } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      expect(broadcast).toHaveBeenCalledTimes(1);

      // 插件把「已取消」画在自己的 run 内 cardId 上,与点击卡位无关。
      tracker.noteCardUpdate('run-card-9', 's1', 'done', 'meka-submit');

      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
      expect(warn).toHaveBeenLastCalledWith('ghost session activity: done closed session activity', {
        key: 'card-a::sp1',
        sessionId: 's1',
        ghostId: 'meka-submit',
      });
    });

    it('插件在另一次调用的卡位上先发 working、再发 done → 仍收口被点那张卡上的点击', () => {
      const { tracker, broadcast } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      // 另一次 submit 调用把自己的确认单画在 cardId B 上(state:'working'),被跟踪。
      tracker.noteCardUpdate('card-b', 's1', 'working', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(true);

      // 用户点的是 A 那张卡的「先不提交」,插件把「已取消」画在 B 上(state:'done')。
      tracker.noteCardUpdate('card-b', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2); // 0→1 一次,收口一次
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    });

    // 回归(2026-11-30):30s 版本会误伤"正常但慢"的动作——最典型是插件弹宿主原生
    // 确认框(confirm-request):用户看着确认单想 40 秒就被判成"没有后续",忙态提前
    // 熄掉;用户确认后插件再供片会闪断一次。宿主自持的等待期间必须挂起兜底计时。
    it('宿主自持的确认框打开期间跨过 followUp 窗口 → 不误收;关闭后 done 仍能收口', () => {
      const { tracker, broadcast, fire, pendingTimerIds, advance, delayOf } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      const [followUpTimer] = pendingTimerIds();
      expect(delayOf(followUpTimer)).toBe(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);

      // 插件经 confirm-request 弹宿主确认框:用户在看单子,这不是"插件没有后续"。
      advance(10_000);
      tracker.holdForGhost('meka-submit', 'confirm');
      const [heldTimer] = pendingTimerIds();
      // 挂起期间只剩手势绝对上限;原来 120s 的窗口到点也不能收口。
      expect(delayOf(heldTimer)).toBe(GHOST_SESSION_ACTION_MAX_MS - 10_000);
      advance(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);
      fire(heldTimer); // 到点触发:挂起中重新武装,不收口
      expect(tracker.isSessionBusy('s1')).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(1);

      // 用户确认 / 取消,确认框关闭 → 恢复计时;插件随后发 done 照常收口。
      tracker.releaseForGhost('meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(true);
      tracker.noteCardUpdate('card-a::sp1', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    });

    it('确认框关闭后插件仍无后续 → 从释放时刻重新起算并在窗口到点收口', () => {
      const { tracker, broadcast, warn, fire, pendingTimerIds, advance, delayOf } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      advance(10_000);
      tracker.holdForGhost('meka-submit', 'confirm');
      advance(300_000); // 用户在框上停留 5 分钟,不能算到插件头上
      tracker.releaseForGhost('meka-submit');

      const [resumed] = pendingTimerIds();
      expect(delayOf(resumed)).toBe(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);
      advance(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);
      fire(resumed);

      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
      expect(warn).toHaveBeenLastCalledWith('ghost session activity: card action no follow-up', {
        key: 'card-a::sp1',
        sessionId: 's1',
        afterMs: GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS,
      });
    });

    it('按会话兜底不误伤同会话其它插件的活动与已供过片的点击', () => {
      const { tracker } = makeTracker(120_000);
      tracker.begin('submit-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      tracker.begin('p4-a::sp1', 's1', { gesture: true, ghostId: 'meka-p4' });

      // meka-p4 自己 run 内卡位的 done:只收口它自己的那次点击。
      tracker.noteCardUpdate('p4-run-card', 's1', 'done', 'meka-p4');
      expect(tracker.isSessionBusy('s1')).toBe(true);

      // 同一意识但已经给衍生卡供过片的点击:不因另一个陌生 callId 的 done 被收口。
      tracker.begin('submit-b::sp1', 's2', { gesture: true, ghostId: 'meka-submit' });
      tracker.noteCardUpdate('submit-b::sp1', 's2', 'working', 'meka-submit');
      tracker.noteCardUpdate('run-x', 's2', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s2')).toBe(true);

      // 剩下这次点击自己的 done 到了才熄。
      tracker.noteCardUpdate('submit-run-card', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
    });
  });

  it('TTL 常量覆盖 mivo 单窗轮询(105s)', () => {
    expect(GHOST_SESSION_ACTIVITY_TTL_MS).toBeGreaterThan(105_000);
  });

  // anySessionBusy 给「这个破坏性动作会不会打断正在干的活」这类全局判定用(更新重启前的
  // 阻断探针)。那些调用方没有 sessionId 可传,而 renderer 侧的 store 只靠 0↔1 推送累积、
  // 没有全量快照通道,不能当权威来源。
  describe('anySessionBusy', () => {
    it('没有任何在途活动时为 false', () => {
      const { tracker } = makeTracker();
      expect(tracker.anySessionBusy()).toBe(false);
    });

    it('任意会话有在途活动即为 true', () => {
      const { tracker } = makeTracker();
      tracker.begin('k1', 's1');
      expect(tracker.anySessionBusy()).toBe(true);
    });

    it('多会话时要等最后一个结束才回到 false', () => {
      const { tracker } = makeTracker();
      tracker.begin('k1', 's1');
      tracker.begin('k2', 's2');
      tracker.end('k1');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      // s2 还在干活 —— 此时重启仍会打断它。
      expect(tracker.anySessionBusy()).toBe(true);
      tracker.end('k2');
      expect(tracker.anySessionBusy()).toBe(false);
    });

    it('TTL 兜底熄灭后也回到 false(意识崩了不会永久拦住重启)', () => {
      const { tracker, pendingTimerIds, fire } = makeTracker();
      tracker.begin('k1', 's1');
      expect(tracker.anySessionBusy()).toBe(true);
      const [ttl] = pendingTimerIds();
      fire(ttl);
      expect(tracker.anySessionBusy()).toBe(false);
    });
  });
});
