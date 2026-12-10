import { psbStreamCaptureIsPassthroughInput } from '../../../../shared/psb-workspace-admin';

export interface PsbStreamPoint {
  readonly x: number;
  readonly y: number;
}

export interface PsbStreamSize {
  readonly width: number;
  readonly height: number;
}

export interface PsbStreamRect extends PsbStreamPoint, PsbStreamSize {}

export interface PsbStreamClientPoint {
  readonly clientX: number;
  readonly clientY: number;
}

function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function fitContentIntoRect(content: PsbStreamSize, viewport: PsbStreamRect): PsbStreamRect {
  if (
    !isPositive(content.width) ||
    !isPositive(content.height) ||
    !isPositive(viewport.width) ||
    !isPositive(viewport.height)
  ) {
    return { x: viewport.x, y: viewport.y, width: 0, height: 0 };
  }
  const scale = Math.min(viewport.width / content.width, viewport.height / content.height);
  const width = content.width * scale;
  const height = content.height * scale;
  return {
    x: viewport.x + (viewport.width - width) / 2,
    y: viewport.y + (viewport.height - height) / 2,
    width,
    height,
  };
}

function unitToRemotePixels(unit: number, size: number): number {
  const pixels = Math.max(0, Math.floor(size));
  if (pixels <= 0) return 0;
  return Math.min(pixels - 1, Math.max(0, Math.round(unit * pixels)));
}

export function mapClientPointToRemote(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly canvasRect: PsbStreamRect;
  readonly remoteWidth: number;
  readonly remoteHeight: number;
  readonly contain?: boolean;
}): PsbStreamPoint | null {
  const { clientX, clientY, canvasRect, remoteWidth, remoteHeight } = input;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  if (!isPositive(remoteWidth) || !isPositive(remoteHeight)) return null;
  if (!isPositive(canvasRect.width) || !isPositive(canvasRect.height)) return null;
  if (!Number.isFinite(canvasRect.x) || !Number.isFinite(canvasRect.y)) return null;

  const content =
    input.contain === false
      ? { x: canvasRect.x, y: canvasRect.y, width: canvasRect.width, height: canvasRect.height }
      : fitContentIntoRect({ width: remoteWidth, height: remoteHeight }, canvasRect);
  if (!isPositive(content.width) || !isPositive(content.height)) return null;

  return {
    x: unitToRemotePixels(clampUnit((clientX - content.x) / content.width), remoteWidth),
    y: unitToRemotePixels(clampUnit((clientY - content.y) / content.height), remoteHeight),
  };
}

export const WHEEL_DELTA_MODE_PIXEL = 0;
export const WHEEL_DELTA_MODE_LINE = 1;
export const WHEEL_DELTA_MODE_PAGE = 2;

export const WHEEL_PIXELS_PER_LINE = 16;

export function wheelToRemoteDeltas(
  event: { readonly deltaX: number; readonly deltaY: number; readonly deltaMode: number },
  viewport: PsbStreamSize,
): { readonly deltaX: number; readonly deltaY: number } {
  let scaleX = 1;
  let scaleY = 1;
  if (event.deltaMode === WHEEL_DELTA_MODE_LINE) {
    scaleX = WHEEL_PIXELS_PER_LINE;
    scaleY = WHEEL_PIXELS_PER_LINE;
  } else if (event.deltaMode === WHEEL_DELTA_MODE_PAGE) {
    scaleX = Math.max(1, viewport.width);
    scaleY = Math.max(1, viewport.height);
  }
  return {
    deltaX: Number.isFinite(event.deltaX) ? event.deltaX * scaleX : 0,
    deltaY: Number.isFinite(event.deltaY) ? event.deltaY * scaleY : 0,
  };
}

export type PsbStreamPointerMoveEvent = {
  readonly kind: 'pointermove';
  readonly x: number;
  readonly y: number;
};

export type PsbStreamPointerButtonEvent = {
  readonly kind: 'pointerdown' | 'pointerup';
  readonly x: number;
  readonly y: number;
  readonly button: number;
};

export type PsbStreamWheelEvent = {
  readonly kind: 'wheel';
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
};

export type PsbStreamKeyboardEvent = {
  readonly kind: 'keydown' | 'keyup';
  readonly key: string;
  readonly code?: string;
};

export type PsbStreamInputEvent =
  | PsbStreamPointerMoveEvent
  | PsbStreamPointerButtonEvent
  | PsbStreamWheelEvent
  | PsbStreamKeyboardEvent;

export function pointerMoveEvent(point: PsbStreamPoint): PsbStreamPointerMoveEvent {
  return { kind: 'pointermove', x: point.x, y: point.y };
}

export function pointerButtonEvent(
  kind: 'pointerdown' | 'pointerup',
  point: PsbStreamPoint,
  button: number,
): PsbStreamPointerButtonEvent {
  return { kind, x: point.x, y: point.y, button };
}

export function wheelEvent(
  point: PsbStreamPoint,
  event: { readonly deltaX: number; readonly deltaY: number; readonly deltaMode: number },
  viewport: PsbStreamSize,
): PsbStreamWheelEvent {
  const deltas = wheelToRemoteDeltas(event, viewport);
  return { kind: 'wheel', x: point.x, y: point.y, deltaX: deltas.deltaX, deltaY: deltas.deltaY };
}

export interface PsbStreamKeyboardEventLike {
  readonly type: 'keydown' | 'keyup';
  readonly key: string;
  readonly code?: string;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export function keyboardToRemoteEvents(
  event: PsbStreamKeyboardEventLike,
): PsbStreamKeyboardEvent[] {
  if (event.key === '') return [];
  const code = typeof event.code === 'string' && event.code.length > 0 ? event.code : undefined;
  if (event.type === 'keydown') {
    if (event.isComposing === true || event.keyCode === 229) return [];
    if (event.repeat === true) return [];
  }
  if (event.key === 'Unidentified' && code === undefined) return [];
  return [
    code === undefined
      ? { kind: event.type, key: event.key }
      : { kind: event.type, key: event.key, code },
  ];
}

export function isCapturePassthroughKey(
  event: {
    readonly key?: string;
    readonly code?: string;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly shiftKey?: boolean;
  },
  platform: string,
): boolean {
  return psbStreamCaptureIsPassthroughInput(
    {
      key: typeof event.key === 'string' ? event.key : '',
      code: typeof event.code === 'string' ? event.code : '',
      meta: event.metaKey === true,
      control: event.ctrlKey === true,
      alt: event.altKey === true,
      shift: event.shiftKey === true,
    },
    platform,
  );
}

export interface KeyboardLockApi {
  readonly lock?: () => Promise<void>;
  readonly unlock?: () => void;
}

export function keyboardLockApiOf(navigatorLike: unknown): KeyboardLockApi | null {
  if (typeof navigatorLike !== 'object' || navigatorLike === null) return null;
  const keyboard = (navigatorLike as { readonly keyboard?: unknown }).keyboard;
  if (typeof keyboard !== 'object' || keyboard === null) return null;
  return keyboard as KeyboardLockApi;
}

export interface PsbStreamPressedKey {
  readonly key: string;
  readonly code?: string;
}

export function pressedKeyId(event: { readonly key: string; readonly code?: string }): string {
  const code = typeof event.code === 'string' && event.code.length > 0 ? event.code : undefined;
  return code ?? event.key;
}

export function releaseAllPayload(
  pressedKeys: ReadonlyMap<string, PsbStreamPressedKey>,
  pressedButtons: ReadonlySet<number>,
  at: PsbStreamPoint | null,
): PsbStreamInputEvent[] {
  const events: PsbStreamInputEvent[] = [];
  for (const pressed of pressedKeys.values()) {
    events.push(
      pressed.code === undefined
        ? { kind: 'keyup', key: pressed.key }
        : { kind: 'keyup', key: pressed.key, code: pressed.code },
    );
  }
  if (at === null) return events;
  for (const button of pressedButtons) {
    events.push({ kind: 'pointerup', x: at.x, y: at.y, button });
  }
  return events;
}

export class PsbStreamPressedState {
  private readonly keys = new Map<string, PsbStreamPressedKey>();
  private readonly buttons = new Set<number>();

  keyDown(event: PsbStreamPressedKey): void {
    const id = pressedKeyId(event);
    if (!this.keys.has(id)) this.keys.set(id, { key: event.key, code: event.code });
  }

  keyUp(event: PsbStreamPressedKey): void {
    this.keys.delete(pressedKeyId(event));
  }

  hasKey(event: PsbStreamPressedKey): boolean {
    return this.keys.has(pressedKeyId(event));
  }

  pointerDown(button: number): void {
    this.buttons.add(button);
  }

  pointerUp(button: number): void {
    this.buttons.delete(button);
  }

  get pressedKeys(): ReadonlyMap<string, PsbStreamPressedKey> {
    return this.keys;
  }

  get pressedButtons(): ReadonlySet<number> {
    return this.buttons;
  }

  get pressedButtonCount(): number {
    return this.buttons.size;
  }

  releaseButtonsPayload(at: PsbStreamPoint | null): PsbStreamInputEvent[] {
    const events = releaseAllPayload(new Map(), this.buttons, at);
    this.buttons.clear();
    return events;
  }

  releaseAllPayload(at: PsbStreamPoint | null): PsbStreamInputEvent[] {
    const events = releaseAllPayload(this.keys, this.buttons, at);
    this.clear();
    return events;
  }

  clear(): void {
    this.keys.clear();
    this.buttons.clear();
  }
}

export interface PsbStreamFrameScheduler {
  schedule(callback: () => void): () => void;
}

export const psbStreamBrowserFrameScheduler: PsbStreamFrameScheduler = {
  schedule(callback) {
    if (typeof requestAnimationFrame === 'function') {
      const handle = requestAnimationFrame(() => callback());
      return () => cancelAnimationFrame(handle);
    }
    const handle = setTimeout(callback, 16);
    return () => clearTimeout(handle);
  },
};

export class PsbStreamInputPump {
  private move: PsbStreamPoint | null = null;
  private cancelFrame: (() => void) | null = null;
  private disposed = false;
  private readonly send: (event: PsbStreamInputEvent) => void;
  private readonly scheduler: PsbStreamFrameScheduler;

  constructor(options: {
    readonly send: (event: PsbStreamInputEvent) => void;
    readonly scheduler?: PsbStreamFrameScheduler;
  }) {
    this.send = options.send;
    this.scheduler = options.scheduler ?? psbStreamBrowserFrameScheduler;
  }

  queueMove(point: PsbStreamPoint): void {
    if (this.disposed) return;
    this.move = point;
    if (this.cancelFrame !== null) return;
    this.cancelFrame = this.scheduler.schedule(() => {
      this.cancelFrame = null;
      this.flushMove();
    });
  }

  sendEdge(event: PsbStreamInputEvent): void {
    if (this.disposed) return;
    this.flushMove();
    this.send(event);
  }

  flushMove(): void {
    const point = this.move;
    this.move = null;
    if (point === null) return;
    this.send(pointerMoveEvent(point));
  }

  clear(): void {
    this.move = null;
    this.cancelFrame?.();
    this.cancelFrame = null;
  }

  get hasPendingMove(): boolean {
    return this.move !== null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }
}
