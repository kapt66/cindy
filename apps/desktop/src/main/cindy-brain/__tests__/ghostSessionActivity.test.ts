import { describe, expect, it, vi } from 'vitest';

import {
  GHOST_SESSION_ACTION_MAX_MS,
  GHOST_SESSION_ACTIVITY_TTL_MS,
  GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS,
  GhostSessionActivityTracker,
} from '../ghostSessionActivity';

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
    expect(broadcast).toHaveBeenCalledTimes(1);

    tracker.end('k1');
    expect(broadcast).toHaveBeenCalledTimes(1);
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
    fire(t1);
    expect(tracker.isSessionBusy('s1')).toBe(true);

    tracker.noteCardUpdate('k1', null, null);
    expect(tracker.isSessionBusy('s1')).toBe(true);

    tracker.noteCardUpdate('kx', 's2', null);
    expect(tracker.isSessionBusy('s2')).toBe(false);
    expect(broadcast).not.toHaveBeenCalledWith('s2', true);
  });

  it('未跟踪 key 的 working 更新补开(TTL 过期 / 重启后仍在干活)', () => {
    const { tracker, broadcast } = makeTracker();
    tracker.noteCardUpdate('k9', 's9', 'working');
    expect(tracker.isSessionBusy('s9')).toBe(true);
    expect(broadcast).toHaveBeenCalledWith('s9', true);
    tracker.noteCardUpdate('k10', null, 'working');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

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
    expect(tracker.isSessionBusy('s1')).toBe(true);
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

  it('working 续期不越过手势绝对上限:到点由宿主收口并广播一次 idle', () => {
    const {
      tracker, broadcast, warn, advance, delayOf, fire, pendingTimerIds,
    } = makeTracker();
    expect(GHOST_SESSION_ACTION_MAX_MS).toBeGreaterThan(GHOST_SESSION_ACTIVITY_TTL_MS);
    tracker.begin('k1', 's1');
    expect(broadcast).toHaveBeenCalledTimes(1);

    for (let second = 1; second <= 540; second += 1) {
      advance(1000);
      tracker.noteCardUpdate('k1', 's1', 'working');
    }
    expect(tracker.isSessionBusy('s1')).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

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

      advance(25_000);
      tracker.noteCardUpdate('root', 's1', 'working', 'meka-submit');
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
      tracker.noteCardUpdate('card-b', 's1', 'working', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(true);

      tracker.noteCardUpdate('card-b', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith('s1', false);
    });

    it('宿主自持的确认框打开期间跨过 followUp 窗口 → 不误收;关闭后 done 仍能收口', () => {
      const { tracker, broadcast, fire, pendingTimerIds, advance, delayOf } = makeTracker();
      tracker.begin('card-a::sp1', 's1', { gesture: true, ghostId: 'meka-submit' });
      const [followUpTimer] = pendingTimerIds();
      expect(delayOf(followUpTimer)).toBe(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);

      advance(10_000);
      tracker.holdForGhost('meka-submit', 'confirm');
      const [heldTimer] = pendingTimerIds();
      expect(delayOf(heldTimer)).toBe(GHOST_SESSION_ACTION_MAX_MS - 10_000);
      advance(GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS);
      fire(heldTimer);
      expect(tracker.isSessionBusy('s1')).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(1);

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
      advance(300_000);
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

      tracker.noteCardUpdate('p4-run-card', 's1', 'done', 'meka-p4');
      expect(tracker.isSessionBusy('s1')).toBe(true);

      tracker.begin('submit-b::sp1', 's2', { gesture: true, ghostId: 'meka-submit' });
      tracker.noteCardUpdate('submit-b::sp1', 's2', 'working', 'meka-submit');
      tracker.noteCardUpdate('run-x', 's2', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s2')).toBe(true);

      tracker.noteCardUpdate('submit-run-card', 's1', 'done', 'meka-submit');
      expect(tracker.isSessionBusy('s1')).toBe(false);
    });
  });

  it('TTL 常量覆盖 mivo 单窗轮询(105s)', () => {
    expect(GHOST_SESSION_ACTIVITY_TTL_MS).toBeGreaterThan(105_000);
  });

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
