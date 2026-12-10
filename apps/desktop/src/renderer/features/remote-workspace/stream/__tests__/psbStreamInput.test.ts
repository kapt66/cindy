import { describe, expect, it } from 'vitest';

import {
  PsbStreamInputPump,
  PsbStreamPressedState,
  fitContentIntoRect,
  isCapturePassthroughKey,
  keyboardToRemoteEvents,
  mapClientPointToRemote,
  pointerButtonEvent,
  pointerMoveEvent,
  releaseAllPayload,
  wheelEvent,
  wheelToRemoteDeltas,
  WHEEL_DELTA_MODE_LINE,
  WHEEL_DELTA_MODE_PAGE,
  WHEEL_DELTA_MODE_PIXEL,
  WHEEL_PIXELS_PER_LINE,
  type PsbStreamInputEvent,
  type PsbStreamPoint,
} from '../psbStreamInput';

describe('mapClientPointToRemote', () => {
  const rect = { x: 0, y: 0, width: 960, height: 540 };
  const remote = { remoteWidth: 1920, remoteHeight: 1080 };

  it('maps the browser point onto remote screen pixels', () => {
    expect(
      mapClientPointToRemote({ clientX: 480, clientY: 270, canvasRect: rect, ...remote }),
    ).toEqual({ x: 960, y: 540 });
    expect(mapClientPointToRemote({ clientX: 0, clientY: 0, canvasRect: rect, ...remote })).toEqual(
      { x: 0, y: 0 },
    );
    expect(
      mapClientPointToRemote({ clientX: 960, clientY: 540, canvasRect: rect, ...remote }),
    ).toEqual({ x: 1919, y: 1079 });
  });

  it('clamps points in the letterbox bars to the picture edge', () => {
    const letterboxed = { x: 0, y: 0, width: 1000, height: 540 };
    expect(
      mapClientPointToRemote({ clientX: 5, clientY: 270, canvasRect: letterboxed, ...remote }),
    ).toEqual({ x: 0, y: 540 });
    expect(
      mapClientPointToRemote({ clientX: 995, clientY: 270, canvasRect: letterboxed, ...remote }),
    ).toEqual({ x: 1919, y: 540 });
    expect(
      mapClientPointToRemote({
        clientX: 120,
        clientY: 0,
        canvasRect: { x: 100, y: 10, width: 1000, height: 540 },
        ...remote,
      }),
    ).toEqual({ x: 0, y: 0 });
    expect(
      fitContentIntoRect({ width: 1920, height: 1080 }, { x: 0, y: 0, width: 1000, height: 540 }),
    ).toEqual({ x: 20, y: 0, width: 960, height: 540 });
  });

  it('fills the whole rect when the picture is stretched (contain=false)', () => {
    expect(
      mapClientPointToRemote({
        clientX: 500,
        clientY: 270,
        canvasRect: { x: 0, y: 0, width: 1000, height: 540 },
        ...remote,
        contain: false,
      }),
    ).toEqual({ x: 960, y: 540 });
  });

  it('drops events instead of inventing 0,0 before the picture size is known', () => {
    expect(
      mapClientPointToRemote({
        clientX: 10,
        clientY: 10,
        canvasRect: rect,
        remoteWidth: 0,
        remoteHeight: 0,
      }),
    ).toBeNull();
    expect(
      mapClientPointToRemote({
        clientX: 10,
        clientY: 10,
        canvasRect: { x: 0, y: 0, width: 0, height: 0 },
        ...remote,
      }),
    ).toBeNull();
    expect(
      mapClientPointToRemote({ clientX: Number.NaN, clientY: 10, canvasRect: rect, ...remote }),
    ).toBeNull();
  });
});

describe('wheelToRemoteDeltas', () => {
  const viewport = { width: 1000, height: 500 };

  it('passes pixel deltas through', () => {
    expect(
      wheelToRemoteDeltas({ deltaX: 12, deltaY: -40, deltaMode: WHEEL_DELTA_MODE_PIXEL }, viewport),
    ).toEqual({ deltaX: 12, deltaY: -40 });
  });

  it('converts line mode to pixels with the shared line height', () => {
    expect(
      wheelToRemoteDeltas({ deltaX: 0, deltaY: 3, deltaMode: WHEEL_DELTA_MODE_LINE }, viewport),
    ).toEqual({ deltaX: 0, deltaY: 3 * WHEEL_PIXELS_PER_LINE });
  });

  it('converts page mode to the viewport size', () => {
    expect(
      wheelToRemoteDeltas({ deltaX: 0, deltaY: 1, deltaMode: WHEEL_DELTA_MODE_PAGE }, viewport),
    ).toEqual({ deltaX: 0, deltaY: 500 });
    expect(
      wheelToRemoteDeltas({ deltaX: 2, deltaY: 0, deltaMode: WHEEL_DELTA_MODE_PAGE }, viewport),
    ).toEqual({ deltaX: 2000, deltaY: 0 });
  });

  it('never emits non-finite deltas', () => {
    expect(
      wheelToRemoteDeltas(
        { deltaX: Number.NaN, deltaY: Number.POSITIVE_INFINITY, deltaMode: WHEEL_DELTA_MODE_PIXEL },
        viewport,
      ),
    ).toEqual({ deltaX: 0, deltaY: 0 });
  });

  it('builds a wheel event with the pointer position in remote pixels', () => {
    expect(
      wheelEvent(
        { x: 806, y: 399 },
        { deltaX: 0, deltaY: 100, deltaMode: WHEEL_DELTA_MODE_PIXEL },
        viewport,
      ),
    ).toEqual({ kind: 'wheel', x: 806, y: 399, deltaX: 0, deltaY: 100 });
  });
});

describe('keyboardToRemoteEvents', () => {
  it('keeps key + code and forwards modifier keys on their own edges', () => {
    expect(keyboardToRemoteEvents({ type: 'keydown', key: 'a', code: 'KeyA' })).toEqual([
      { kind: 'keydown', key: 'a', code: 'KeyA' },
    ]);
    expect(keyboardToRemoteEvents({ type: 'keyup', key: 'a', code: 'KeyA' })).toEqual([
      { kind: 'keyup', key: 'a', code: 'KeyA' },
    ]);
    expect(keyboardToRemoteEvents({ type: 'keydown', key: 'Shift', code: 'ShiftLeft' })).toEqual([
      { kind: 'keydown', key: 'Shift', code: 'ShiftLeft' },
    ]);
    expect(keyboardToRemoteEvents({ type: 'keydown', key: 'a' })).toEqual([
      { kind: 'keydown', key: 'a' },
    ]);
  });

  it('ignores key repeat and IME composition', () => {
    expect(
      keyboardToRemoteEvents({ type: 'keydown', key: 'a', code: 'KeyA', repeat: true }),
    ).toEqual([]);
    expect(
      keyboardToRemoteEvents({ type: 'keydown', key: 'a', code: 'KeyA', isComposing: true }),
    ).toEqual([]);
    expect(
      keyboardToRemoteEvents({ type: 'keydown', key: 'Process', code: 'KeyA', keyCode: 229 }),
    ).toEqual([]);
    expect(
      keyboardToRemoteEvents({ type: 'keyup', key: 'a', code: 'KeyA', isComposing: true }),
    ).toEqual([{ kind: 'keyup', key: 'a', code: 'KeyA' }]);
  });

  it('drops events without a usable key identity', () => {
    expect(keyboardToRemoteEvents({ type: 'keydown', key: '' })).toEqual([]);
    expect(keyboardToRemoteEvents({ type: 'keydown', key: 'Unidentified' })).toEqual([]);
    expect(keyboardToRemoteEvents({ type: 'keydown', key: 'Unidentified', code: 'KeyA' })).toEqual([
      { kind: 'keydown', key: 'Unidentified', code: 'KeyA' },
    ]);
  });
});

describe('full-screen capture rules', () => {
  it('leaves only the host rescue shortcuts to the browser', () => {
    expect(isCapturePassthroughKey({ key: 'Escape', code: 'Escape' }, 'win32')).toBe(true);
    expect(isCapturePassthroughKey({ key: 'F5', code: 'F5' }, 'win32')).toBe(true);
    expect(isCapturePassthroughKey({ key: 'F11', code: 'F11' }, 'win32')).toBe(true);
    expect(isCapturePassthroughKey({ key: 'F12', code: 'F12' }, 'win32')).toBe(true);
    expect(isCapturePassthroughKey({ key: 'F5' }, 'win32')).toBe(true);
    expect(
      isCapturePassthroughKey({ key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true }, 'win32'),
    ).toBe(true);
    expect(
      isCapturePassthroughKey({ key: 'c', code: 'KeyC', ctrlKey: true, shiftKey: true }, 'win32'),
    ).toBe(true);
    expect(
      isCapturePassthroughKey({ key: 'i', code: 'KeyI', metaKey: true, altKey: true }, 'darwin'),
    ).toBe(true);
    expect(
      isCapturePassthroughKey({ key: 'i', code: 'KeyI', metaKey: true, altKey: true }, 'win32'),
    ).toBe(false);
    expect(
      isCapturePassthroughKey({ key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true }, 'darwin'),
    ).toBe(false);
    expect(isCapturePassthroughKey({ key: 's', code: 'KeyS', ctrlKey: true }, 'win32')).toBe(false);
    expect(isCapturePassthroughKey({ key: 'a', code: 'KeyA' }, 'win32')).toBe(false);
    expect(isCapturePassthroughKey({ key: 'Alt', code: 'AltLeft' }, 'win32')).toBe(false);
    expect(isCapturePassthroughKey({ key: 'i', code: 'KeyI', ctrlKey: true }, 'win32')).toBe(false);
  });

});

describe('pressed state and release-all', () => {
  it('releases every pressed key and mouse button at the last known position', () => {
    const pressed = new PsbStreamPressedState();
    pressed.keyDown({ key: 'Shift', code: 'ShiftLeft' });
    pressed.keyDown({ key: 'a', code: 'KeyA' });
    pressed.pointerDown(0);
    pressed.pointerDown(2);

    const events = pressed.releaseAllPayload({ x: 10, y: 20 });
    expect(events).toEqual([
      { kind: 'keyup', key: 'Shift', code: 'ShiftLeft' },
      { kind: 'keyup', key: 'a', code: 'KeyA' },
      { kind: 'pointerup', x: 10, y: 20, button: 0 },
      { kind: 'pointerup', x: 10, y: 20, button: 2 },
    ]);
    expect(pressed.releaseAllPayload({ x: 10, y: 20 })).toEqual([]);
  });

  it('does not invent mouse releases before the remote position is known', () => {
    const pressed = new PsbStreamPressedState();
    pressed.keyDown({ key: 'Alt', code: 'AltLeft' });
    pressed.pointerDown(0);
    expect(pressed.releaseAllPayload(null)).toEqual([
      { kind: 'keyup', key: 'Alt', code: 'AltLeft' },
    ]);
    expect(pressed.pressedButtonCount).toBe(0);
  });

  it('keeps keyboard state when only the pointer is cancelled', () => {
    const pressed = new PsbStreamPressedState();
    pressed.keyDown({ key: 'Ctrl', code: 'ControlLeft' });
    pressed.pointerDown(0);
    expect(pressed.releaseButtonsPayload({ x: 5, y: 6 })).toEqual([
      { kind: 'pointerup', x: 5, y: 6, button: 0 },
    ]);
    expect(pressed.hasKey({ key: 'Ctrl', code: 'ControlLeft' })).toBe(true);
  });

  it('tracks keys by physical code so left/right modifiers do not collide', () => {
    const pressed = new PsbStreamPressedState();
    pressed.keyDown({ key: 'Shift', code: 'ShiftLeft' });
    pressed.keyDown({ key: 'Shift', code: 'ShiftRight' });
    expect(pressed.pressedKeys.size).toBe(2);
    pressed.keyUp({ key: 'Shift', code: 'ShiftRight' });
    expect(pressed.releaseAllPayload({ x: 0, y: 0 })).toEqual([
      { kind: 'keyup', key: 'Shift', code: 'ShiftLeft' },
    ]);
  });

  it('exposes the standalone release payload for callers that keep their own state', () => {
    const keys = new Map([
      ['KeyA', { key: 'a', code: 'KeyA' }],
      ['ShiftLeft', { key: 'Shift', code: 'ShiftLeft' }],
    ]);
    const buttons = new Set([1]);
    expect(releaseAllPayload(keys, buttons, { x: 7, y: 8 })).toEqual([
      { kind: 'keyup', key: 'a', code: 'KeyA' },
      { kind: 'keyup', key: 'Shift', code: 'ShiftLeft' },
      { kind: 'pointerup', x: 7, y: 8, button: 1 },
    ]);
  });
});

function manualScheduler() {
  const pending: Array<{ callback: () => void }> = [];
  return {
    scheduler: {
      schedule: (callback: () => void) => {
        const entry = { callback };
        pending.push(entry);
        return () => {
          const index = pending.indexOf(entry);
          if (index >= 0) pending.splice(index, 1);
        };
      },
    },
    runFrame: () => {
      const current = pending.splice(0);
      for (const entry of current) entry.callback();
    },
    pendingCount: () => pending.length,
  };
}

describe('PsbStreamInputPump', () => {
  function createPump() {
    const sent: PsbStreamInputEvent[] = [];
    const frame = manualScheduler();
    const pump = new PsbStreamInputPump({
      send: (event) => sent.push(event),
      scheduler: frame.scheduler,
    });
    return { sent, pump, frame };
  }

  it('coalesces pointer moves into one event per frame and keeps the last position', () => {
    const { sent, pump, frame } = createPump();
    const points: PsbStreamPoint[] = [
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ];
    for (const point of points) pump.queueMove(point);
    expect(frame.pendingCount()).toBe(1);
    expect(sent).toEqual([]);
    frame.runFrame();
    expect(sent).toEqual([pointerMoveEvent({ x: 3, y: 3 })]);
    pump.queueMove({ x: 4, y: 4 });
    expect(frame.pendingCount()).toBe(1);
    frame.runFrame();
    expect(sent).toEqual([pointerMoveEvent({ x: 3, y: 3 }), pointerMoveEvent({ x: 4, y: 4 })]);
  });

  it('sends edge events immediately and keeps ordering with the pending move', () => {
    const { sent, pump, frame } = createPump();
    pump.queueMove({ x: 9, y: 9 });
    pump.sendEdge(pointerButtonEvent('pointerdown', { x: 9, y: 9 }, 0));
    expect(sent).toEqual([
      { kind: 'pointermove', x: 9, y: 9 },
      { kind: 'pointerdown', x: 9, y: 9, button: 0 },
    ]);
    frame.runFrame();
    expect(sent).toHaveLength(2);
  });

  it('drops queued moves on clear and stops sending after dispose', () => {
    const { sent, pump, frame } = createPump();
    pump.queueMove({ x: 1, y: 1 });
    pump.clear();
    expect(pump.hasPendingMove).toBe(false);
    frame.runFrame();
    expect(sent).toEqual([]);
    pump.queueMove({ x: 2, y: 2 });
    pump.dispose();
    frame.runFrame();
    pump.sendEdge(pointerButtonEvent('pointerup', { x: 2, y: 2 }, 0));
    expect(sent).toEqual([]);
  });
});
