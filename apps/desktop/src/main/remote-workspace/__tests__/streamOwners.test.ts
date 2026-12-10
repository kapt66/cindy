import { describe, expect, it } from 'vitest';

import { createPsbStreamOwnerRegistry } from '../streamOwners';

describe('createPsbStreamOwnerRegistry：多窗口串流引用计数', () => {
  it('两个窗口看同一路：先离开的只减计数，最后离开才归零', () => {
    const registry = createPsbStreamOwnerRegistry();
    expect(registry.add('ws-1', 1)).toBe(true);
    expect(registry.add('ws-1', 2)).toBe(false);
    expect(registry.owners('ws-1')).toEqual([1, 2]);

    expect(registry.remove('ws-1', 1)).toBe(false);
    expect(registry.owners('ws-1')).toEqual([2]);
    expect(registry.remove('ws-1', 2)).toBe(true);
    expect(registry.owners('ws-1')).toEqual([]);
    expect(registry.size()).toBe(0);
  });

  it('同一窗口重复登记 / 重复移除都是幂等的（不会把计数刷高或提前归零）', () => {
    const registry = createPsbStreamOwnerRegistry();
    registry.add('ws-1', 7);
    registry.add('ws-1', 7);
    expect(registry.remove('ws-1', 7)).toBe(true);
    expect(registry.remove('ws-1', 7)).toBe(false);
  });

  it('窗口销毁兜底：一次清掉它所有的 key，返回被清空（其它窗口不再观看）的 key', () => {
    const registry = createPsbStreamOwnerRegistry();
    registry.add('ws-1', 1);
    registry.add('ws-1', 2);
    registry.add('ws-2', 1);
    registry.add('ws-3', 3);

    expect(registry.removeOwner(1).sort()).toEqual(['ws-2']);
    expect(registry.owners('ws-1')).toEqual([2]);
    expect(registry.owners('ws-3')).toEqual([3]);
  });

  it('key 之间的计数互不影响（同一窗口可以同时看多个工作区）', () => {
    const registry = createPsbStreamOwnerRegistry();
    registry.add('a', 1);
    registry.add('b', 1);
    expect(registry.remove('a', 1)).toBe(true);
    expect(registry.owners('b')).toEqual([1]);
  });
});
