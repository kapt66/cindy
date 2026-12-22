import { expect, it, vi } from 'vitest';
import { createHistoryPressureMonitor } from './historyMemoryPressure';

it('releases on sustained pressure or a very high sample and limits churn', () => {
  let now = 0;
  let used = 1100;
  const read = vi.fn(() => used);
  const release = vi.fn(() => ({ messageCacheMiBTotal: 13, evictedCount: 2 }));
  const monitor = createHistoryPressureMonitor(release, read, () => now);
  monitor.resume();
  now = 29000;
  monitor.sample();
  expect(read).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();
  now = 30000;
  monitor.sample();
  now = 60000;
  monitor.sample();
  expect(release).toHaveBeenCalledTimes(1);
  now = 345000;
  monitor.resume();
  expect(release).toHaveBeenCalledTimes(1);
  used = 1650;
  now += 30000;
  monitor.sample();
  expect(release).toHaveBeenCalledTimes(2);
});

it('shares the release cooldown across Android trims and heap samples without requiring a heap reading', () => {
  let now = 0;
  const read = vi.fn(() => 1600);
  const release = vi.fn(() => ({ messageCacheMiBTotal: 1, evictedCount: 1 }));
  const monitor = createHistoryPressureMonitor(release, read, () => now);
  monitor.trim();
  monitor.trim();
  expect(read).not.toHaveBeenCalled();
  now = 30_000;
  monitor.resume();
  now = 299_999;
  monitor.trim();
  expect(release).toHaveBeenCalledTimes(1);
  now = 300_000;
  monitor.trim();
  expect(release).toHaveBeenCalledTimes(2);
});
