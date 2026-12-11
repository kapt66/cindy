import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startSharedTaskListPoller } from '../sharedTaskListPoller.js';

let visible: boolean;
let poll: ReturnType<typeof vi.fn<(read: { fresh: boolean }) => Promise<number | null>>>;
const reads = () => poll.mock.calls.length;
beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  poll = vi.fn(async () => 0);
});
afterEach(() => { vi.useRealTimers(); });

it('reads every 60 s while empty and every 30 s with shares', async () => {
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(reads()).toBe(1);
  poll.mockResolvedValue(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads()).toBe(3);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads()).toBe(4);
  poller.dispose();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads()).toBe(4);
});

it('backs off failed reads up to 15 s and resets to the normal cadence on success', async () => {
  poll.mockRejectedValueOnce(new Error('not connected')).mockResolvedValue(null);
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  for (const [index, delay] of [2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(reads()).toBe(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(index + 2);
  }
  poll.mockResolvedValueOnce(2);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(reads()).toBe(7);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(reads()).toBe(7);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(8);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(reads()).toBe(8);
  poll.mockResolvedValueOnce(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(9);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(reads()).toBe(9);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(10);
  poller.dispose();
});

it('cancels the pending retry for an immediate fresh read', async () => {
  poll.mockResolvedValueOnce(null);
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  await vi.advanceTimersByTimeAsync(1_000);
  poller.refresh();
  expect(poll.mock.calls).toEqual([[{ fresh: false }], [{ fresh: true }]]);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(3);
  poller.dispose();
});

it('pauses while hidden and rereads on return only when the last read is stale', async () => {
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  await vi.advanceTimersByTimeAsync(0);
  visible = false; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(reads()).toBe(1);
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(2);
  visible = false; poller.visibilityChanged();
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(3);
  poller.dispose();
});

it('does not start hidden, and a refresh while hidden reads on return even after a recent read', async () => {
  visible = false;
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads()).toBe(0);
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(1);
  visible = false; poller.visibilityChanged();
  poller.refresh();
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(2);
  visible = false; poller.visibilityChanged();
  vi.setSystemTime(Date.now() - 3_600_000);
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(3);
  poller.dispose();
});

it('runs a refresh requested during a read once more after it, never concurrently', async () => {
  let finish!: (count: number) => void;
  poll.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  poller.refresh(); poller.refresh();
  expect(reads()).toBe(1);
  finish(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(2);
  expect(poll.mock.calls.map(([read]) => read.fresh)).toEqual([false, true]);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(reads()).toBe(2);
  poller.dispose();
});

it('defers a refresh owed by an in-flight read until the app returns to the foreground', async () => {
  let finish!: (count: number) => void;
  poll.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  poller.refresh();
  visible = false; poller.visibilityChanged();
  finish(0);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(reads()).toBe(1);
  visible = true; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(2);
  expect(poll.mock.calls[1][0]).toEqual({ fresh: true });
  poller.dispose();
});

it('rereads right after a read that was still in flight across a background period', async () => {
  let finish!: (count: number) => void;
  poll.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const poller = startSharedTaskListPoller({ poll, isVisible: () => visible });
  visible = false; poller.visibilityChanged();
  await vi.advanceTimersByTimeAsync(30_000);
  visible = true; poller.visibilityChanged();
  expect(reads()).toBe(1);
  finish(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads()).toBe(2);
  poller.dispose();
});
