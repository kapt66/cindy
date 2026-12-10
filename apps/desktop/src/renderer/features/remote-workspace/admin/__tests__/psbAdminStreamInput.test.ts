// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PsbStreamInputEvent } from '../../stream/psbStreamInput';
import { createPsbStreamInputSender, tryGetAdminStreamInputBridge } from '../psbAdminStreamInput';

function installBridge(psbRemote: unknown): void {
  Object.assign(window, { electronAPI: { psbRemote } });
}

beforeEach(() => {
  installBridge({});
});

afterEach(() => {
  delete (window as { electronAPI?: unknown }).electronAPI;
});

describe('tryGetAdminStreamInputBridge', () => {
  it('returns the channel only when the preload exposes adminStreamInput', () => {
    const adminStreamInput = vi.fn().mockResolvedValue(undefined);
    installBridge({ adminStreamInput });
    expect(tryGetAdminStreamInputBridge()?.adminStreamInput).toBe(adminStreamInput);

    installBridge({});
    expect(tryGetAdminStreamInputBridge()).toBeNull();

    installBridge({ adminStreamInput: 'not-a-function' });
    expect(tryGetAdminStreamInputBridge()).toBeNull();

    delete (window as { electronAPI?: unknown }).electronAPI;
    expect(tryGetAdminStreamInputBridge()).toBeNull();
  });
});

describe('createPsbStreamInputSender', () => {
  it('preserves send order even when the underlying invokes resolve out of order', async () => {
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    };
    const received: string[] = [];
    const resolveQueue: Array<() => void> = [];
    const send = vi.fn(
      (input: { workspaceId: string; event: Record<string, unknown> }) =>
        new Promise<void>((resolve) => {
          resolveQueue.push(() => {
            received.push(String(input.event.kind));
            resolve();
          });
        }),
    );
    const sender = createPsbStreamInputSender({ workspaceId: 'ws-a', send });

    sender.send({ kind: 'pointerdown', x: 1, y: 2, button: 0 });
    sender.send({ kind: 'pointerup', x: 1, y: 2, button: 0 });
    sender.send({ kind: 'keydown', key: 'a', code: 'KeyA' });

    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(received).toEqual([]);
    expect(send).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      event: { kind: 'pointerdown', x: 1, y: 2, button: 0 },
    });

    resolveQueue.shift()?.();
    await settle();
    expect(received).toEqual(['pointerdown']);
    expect(send).toHaveBeenCalledTimes(2);

    resolveQueue.shift()?.();
    await settle();
    expect(received).toEqual(['pointerdown', 'pointerup']);

    resolveQueue.shift()?.();
    await settle();
    expect(received).toEqual(['pointerdown', 'pointerup', 'keydown']);
  });

  it('keeps the chain alive after a failed send and reports it', async () => {
    const onSendError = vi.fn();
    const sent: PsbStreamInputEvent[] = [];
    const sender = createPsbStreamInputSender({
      workspaceId: 'ws-a',
      send: async (input) => {
        if (input.event.kind === 'pointerdown') throw new Error('stream not active');
        sent.push(input.event as unknown as PsbStreamInputEvent);
      },
      onSendError,
    });
    sender.send({ kind: 'pointerdown', x: 0, y: 0, button: 0 });
    sender.send({ kind: 'keyup', key: 'a', code: 'KeyA' });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(onSendError).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ kind: 'keyup', key: 'a', code: 'KeyA' }]);
  });

  it('flushes already queued events after dispose but ignores new ones', async () => {
    const sent: string[] = [];
    const sender = createPsbStreamInputSender({
      workspaceId: 'ws-a',
      send: async (input) => {
        sent.push(String(input.event.kind));
      },
    });
    sender.send({ kind: 'keyup', key: 'Shift', code: 'ShiftLeft' });
    sender.dispose();
    sender.send({ kind: 'keyup', key: 'a', code: 'KeyA' });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(sent).toEqual(['keyup']);
  });
});
