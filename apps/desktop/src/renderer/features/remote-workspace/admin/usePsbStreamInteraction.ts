import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import {
  PsbStreamInputPump,
  PsbStreamPressedState,
  isCapturePassthroughKey,
  keyboardLockApiOf,
  keyboardToRemoteEvents,
  mapClientPointToRemote,
  pointerButtonEvent,
  wheelEvent,
  type PsbStreamInputEvent,
  type PsbStreamPoint,
} from '../stream/psbStreamInput';
import {
  createPsbStreamInputSender,
  tryGetAdminStreamCaptureBridge,
  tryGetAdminStreamInputBridge,
  type PsbStreamInputSender,
} from './psbAdminStreamInput';

export type PsbKeyboardLockState = 'off' | 'locked' | 'unsupported';

export interface PsbStreamInteractionInput {
  readonly workspaceId: string;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly streaming: boolean;
  readonly remoteSize: { readonly width: number | null; readonly height: number | null };
  readonly fullscreen: boolean;
  readonly onSendError?: (error: unknown) => void;
}

export interface PsbStreamInteraction {
  readonly interactive: boolean;
  readonly capture: boolean;
  readonly keyboardLock: PsbKeyboardLockState;
  readonly requestKeyboardLock: () => void;
}

function navigatorLike(): unknown {
  return typeof navigator === 'undefined' ? null : navigator;
}

function rendererPlatform(): string {
  const injected =
    typeof window === 'undefined'
      ? undefined
      : (window as { readonly electronAPI?: { readonly platform?: string } }).electronAPI?.platform;
  if (injected === 'darwin' || injected === 'linux') return injected;
  if (injected === 'win32') return 'win32';
  if (typeof navigator !== 'undefined' && /Macintosh|Mac OS X/i.test(navigator.userAgent)) {
    return 'darwin';
  }
  return 'win32';
}

function releasePointerCaptureOf(stage: HTMLDivElement, pointerId: number | undefined): void {
  if (pointerId === undefined) return;
  if (typeof stage.releasePointerCapture !== 'function') return;
  try {
    stage.releasePointerCapture(pointerId);
  } catch {
  }
}

export function usePsbStreamInteraction(input: PsbStreamInteractionInput): PsbStreamInteraction {
  const { workspaceId, stageRef, canvasRef, streaming, remoteSize, fullscreen } = input;
  const inputBridge = tryGetAdminStreamInputBridge();
  const captureBridge = tryGetAdminStreamCaptureBridge();
  const platform = rendererPlatform();
  const interactive = streaming && inputBridge !== null;
  const onSendErrorRef = useRef(input.onSendError);
  onSendErrorRef.current = input.onSendError;

  const [keyboardLock, setKeyboardLock] = useState<PsbKeyboardLockState>('off');
  const aliveRef = useRef(true);

  const pressedRef = useRef<PsbStreamPressedState | null>(null);
  if (pressedRef.current === null) pressedRef.current = new PsbStreamPressedState();
  const lastPointRef = useRef<PsbStreamPoint | null>(null);
  const senderRef = useRef<PsbStreamInputSender | null>(null);
  const pumpRef = useRef<PsbStreamInputPump | null>(null);

  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const captureRef = useRef(interactive && fullscreen);
  captureRef.current = interactive && fullscreen;
  const remoteSizeRef = useRef(remoteSize);
  remoteSizeRef.current = remoteSize;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!inputBridge) return undefined;
    const sender = createPsbStreamInputSender({
      workspaceId,
      send: (payload) => inputBridge.adminStreamInput(payload),
      onSendError: (error) => onSendErrorRef.current?.(error),
    });
    senderRef.current = sender;
    const pump = new PsbStreamInputPump({ send: (event) => sender.send(event) });
    pumpRef.current = pump;
    return () => {
      const pressed = pressedRef.current;
      if (pressed) {
        for (const event of pressed.releaseAllPayload(lastPointRef.current)) sender.send(event);
      }
      pump.dispose();
      sender.dispose();
      if (pumpRef.current === pump) pumpRef.current = null;
      if (senderRef.current === sender) senderRef.current = null;
    };
  }, [inputBridge, workspaceId]);

  const releaseAll = useCallback(() => {
    pumpRef.current?.clear();
    const sender = senderRef.current;
    const pressed = pressedRef.current;
    if (!sender || !pressed) return;
    for (const event of pressed.releaseAllPayload(lastPointRef.current)) sender.send(event);
  }, []);

  const captureActive = interactive && fullscreen;

  useEffect(() => {
    if (!captureBridge) return undefined;
    const notify = (active: boolean): void => {
      void captureBridge
        .setAdminStreamCaptureActive({ active, workspaceId })
        .catch(() => undefined);
    };
    notify(captureActive);
    const onBlur = (): void => notify(false);
    const onFocus = (): void => {
      if (captureActive) notify(true);
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      if (captureActive) notify(false);
    };
  }, [captureActive, captureBridge, workspaceId]);

  const pointFor = useCallback(
    (event: { readonly clientX: number; readonly clientY: number }): PsbStreamPoint | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const size = remoteSizeRef.current;
      const remoteWidth =
        size.width !== null && Number.isFinite(size.width) && size.width > 0
          ? size.width
          : canvas.width;
      const remoteHeight =
        size.height !== null && Number.isFinite(size.height) && size.height > 0
          ? size.height
          : canvas.height;
      return mapClientPointToRemote({
        clientX: event.clientX,
        clientY: event.clientY,
        canvasRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        remoteWidth,
        remoteHeight,
      });
    },
    [canvasRef],
  );

  useEffect(() => {
    if (!interactive) return undefined;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return undefined;
    const pressed = pressedRef.current;
    if (!pressed) return undefined;

    const sendEdge = (event: PsbStreamInputEvent): void => {
      const pump = pumpRef.current;
      if (pump) pump.sendEdge(event);
      else senderRef.current?.send(event);
    };
    const isPictureTarget = (target: EventTarget | null): boolean => {
      if (target === null) return false;
      return target === stageRef.current || target === canvasRef.current;
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (!interactiveRef.current || !isPictureTarget(event.target)) return;
      const point = pointFor(event);
      if (!point) return;
      try {
        stageRef.current?.focus({ preventScroll: true });
      } catch {
      }
      event.preventDefault();
      if (event.pointerId !== undefined && typeof stage.setPointerCapture === 'function') {
        try {
          stage.setPointerCapture(event.pointerId);
        } catch {
        }
      }
      lastPointRef.current = point;
      pressed.pointerDown(event.button);
      sendEdge(pointerButtonEvent('pointerdown', point, event.button));
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (!interactiveRef.current) return;
      if (!isPictureTarget(event.target) && pressed.pressedButtonCount === 0) return;
      const point = pointFor(event);
      if (!point) return;
      lastPointRef.current = point;
      pumpRef.current?.queueMove(point);
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (!interactiveRef.current) return;
      const tracked = pressed.pressedButtons.has(event.button);
      if (!tracked && !isPictureTarget(event.target)) return;
      const point = pointFor(event) ?? lastPointRef.current;
      pressed.pointerUp(event.button);
      if (point) {
        lastPointRef.current = point;
        sendEdge(pointerButtonEvent('pointerup', point, event.button));
      }
      releasePointerCaptureOf(stage, event.pointerId);
    };

    const onPointerCancel = (event: PointerEvent): void => {
      if (!interactiveRef.current) return;
      for (const payload of pressed.releaseButtonsPayload(lastPointRef.current)) {
        sendEdge(payload);
      }
      releasePointerCaptureOf(stage, event.pointerId);
    };

    const onWheel = (event: WheelEvent): void => {
      if (!interactiveRef.current || !isPictureTarget(event.target)) return;
      const point = pointFor(event);
      if (!point) return;
      event.preventDefault();
      lastPointRef.current = point;
      const rect = stage.getBoundingClientRect();
      sendEdge(
        wheelEvent(point, event, {
          width: Math.max(1, rect.width),
          height: Math.max(1, rect.height),
        }),
      );
    };

    const onBlockedGesture = (event: Event): void => {
      if (!interactiveRef.current || !isPictureTarget(event.target)) return;
      event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (!interactiveRef.current) return;
      const capture = captureRef.current;
      if (!capture && document.activeElement !== stage) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (capture && isCapturePassthroughKey(event, platform)) return;
      if (capture) {
        event.preventDefault();
        event.stopPropagation();
      }
      for (const next of keyboardToRemoteEvents({
        type: 'keydown',
        key: event.key,
        code: event.code,
        repeat: event.repeat,
        isComposing: event.isComposing,
        keyCode: event.keyCode,
      })) {
        pressed.keyDown(next);
        sendEdge(next);
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (!interactiveRef.current) return;
      const capture = captureRef.current;
      const tracked = pressed.hasKey({ key: event.key, code: event.code });
      if (!capture && document.activeElement !== stage && !tracked) return;
      if (capture && isCapturePassthroughKey(event, platform)) return;
      if (capture) {
        event.preventDefault();
        event.stopPropagation();
      }
      const composing = event.isComposing || event.keyCode === 229;
      if (composing && !tracked) return;
      for (const next of keyboardToRemoteEvents({
        type: 'keyup',
        key: event.key,
        code: event.code,
        isComposing: event.isComposing,
        keyCode: event.keyCode,
      })) {
        pressed.keyUp(next);
        sendEdge(next);
      }
    };

    const onWindowBlur = (): void => releaseAll();
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') releaseAll();
    };

    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('contextmenu', onBlockedGesture);
    stage.addEventListener('auxclick', onBlockedGesture);
    stage.addEventListener('dblclick', onBlockedGesture);
    stage.addEventListener('selectstart', onBlockedGesture);
    stage.addEventListener('dragstart', onBlockedGesture);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('contextmenu', onBlockedGesture);
      stage.removeEventListener('auxclick', onBlockedGesture);
      stage.removeEventListener('dblclick', onBlockedGesture);
      stage.removeEventListener('selectstart', onBlockedGesture);
      stage.removeEventListener('dragstart', onBlockedGesture);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [canvasRef, interactive, pointFor, releaseAll, stageRef]);

  useEffect(() => {
    if (!interactive) return undefined;
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onFocusOut = (): void => {
      if (captureRef.current) return;
      releaseAll();
    };
    stage.addEventListener('focusout', onFocusOut);
    return () => stage.removeEventListener('focusout', onFocusOut);
  }, [interactive, releaseAll, stageRef]);

  const previousInteractiveRef = useRef(interactive);
  useEffect(() => {
    if (previousInteractiveRef.current && !interactive) releaseAll();
    previousInteractiveRef.current = interactive;
  }, [interactive, releaseAll]);

  const unlockKeyboardLock = useCallback((): void => {
    const api = keyboardLockApiOf(navigatorLike());
    try {
      api?.unlock?.();
    } catch {
    }
    if (aliveRef.current) setKeyboardLock('off');
  }, []);

  const requestKeyboardLock = useCallback((): void => {
    if (typeof document === 'undefined' || document.fullscreenElement === null) return;
    const api = keyboardLockApiOf(navigatorLike());
    if (!api || typeof api.lock !== 'function') {
      if (aliveRef.current) setKeyboardLock('unsupported');
      return;
    }
    try {
      void api
        .lock()
        .then(() => {
          if (aliveRef.current) setKeyboardLock('locked');
        })
        .catch(() => {
          if (aliveRef.current) setKeyboardLock('unsupported');
        });
    } catch {
      if (aliveRef.current) setKeyboardLock('unsupported');
    }
  }, []);

  const previousFullscreenRef = useRef(fullscreen);
  useEffect(() => {
    const wasFullscreen = previousFullscreenRef.current;
    previousFullscreenRef.current = fullscreen;
    if (fullscreen) {
      try {
        stageRef.current?.focus({ preventScroll: true });
      } catch {
      }
      requestKeyboardLock();
      return;
    }
    if (wasFullscreen) {
      unlockKeyboardLock();
      releaseAll();
    }
  }, [fullscreen, releaseAll, requestKeyboardLock, stageRef, unlockKeyboardLock]);

  useEffect(() => () => unlockKeyboardLock(), [unlockKeyboardLock]);

  return {
    interactive,
    capture: captureActive,
    keyboardLock,
    requestKeyboardLock,
  };
}
