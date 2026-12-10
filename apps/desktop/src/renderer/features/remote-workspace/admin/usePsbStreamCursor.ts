import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

import {
  psbStreamCursorKeyword,
  psbStreamCursorName,
} from '../../../../shared/psb-remote-workspace';
import type { PsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';

export const PSB_STREAM_CURSOR_NAME_ATTRIBUTE = 'data-stream-cursor-name';

export const PSB_STREAM_CURSOR_KEYWORD_ATTRIBUTE = 'data-stream-cursor-keyword';

export interface PsbStreamCursorInput {
  readonly bridge: Pick<PsbWorkspaceAdminBridge, 'onAdminStreamEvent'> | null;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly viewerSessionIdRef: RefObject<string | null>;
  readonly active: boolean;
}

interface CachedCursor {
  readonly keyword: string;
  readonly name: string | null;
  readonly serial: number;
}

interface AppliedCursor {
  readonly keyword: string;
  readonly name: string | null;
}

export function usePsbStreamCursor(input: PsbStreamCursorInput): void {
  const { bridge, canvasRef, stageRef, viewerSessionIdRef, active } = input;
  const latestRef = useRef<CachedCursor | null>(null);
  const appliedRef = useRef<AppliedCursor | null>(null);
  const insideRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;

    const clearCursor = (): void => {
      appliedRef.current = null;
      if (!canvas) return;
      canvas.style.cursor = '';
      canvas.removeAttribute(PSB_STREAM_CURSOR_KEYWORD_ATTRIBUTE);
      canvas.removeAttribute(PSB_STREAM_CURSOR_NAME_ATTRIBUTE);
    };

    const applyCursor = (): void => {
      const target = latestRef.current;
      if (!canvas || !target) return;
      const applied = appliedRef.current;
      if (applied?.keyword === target.keyword && applied.name === target.name) return;
      appliedRef.current = { keyword: target.keyword, name: target.name };
      canvas.style.cursor = target.keyword;
      canvas.setAttribute(PSB_STREAM_CURSOR_KEYWORD_ATTRIBUTE, target.keyword);
      if (target.name === null) canvas.removeAttribute(PSB_STREAM_CURSOR_NAME_ATTRIBUTE);
      else canvas.setAttribute(PSB_STREAM_CURSOR_NAME_ATTRIBUTE, target.name);
    };

    const reset = (): void => {
      latestRef.current = null;
      insideRef.current = false;
      clearCursor();
    };

    reset();
    if (!bridge || !active || !canvas || !stage) return undefined;

    const isOverPicture = (event: { readonly clientX: number; readonly clientY: number }): boolean => {
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return false;
      return (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      );
    };

    const onPointerEnter = (): void => {
      insideRef.current = true;
      applyCursor();
    };
    const onStagePointerMove = (event: PointerEvent): void => {
      if (isOverPicture(event)) {
        insideRef.current = true;
        applyCursor();
        return;
      }
      if (insideRef.current) {
        insideRef.current = false;
        clearCursor();
      }
    };
    const onStagePointerLeave = (): void => {
      insideRef.current = false;
      clearCursor();
    };

    const unsubscribe = bridge.onAdminStreamEvent((event) => {
      if (event.type === 'closed' || event.type === 'error') {
        reset();
        return;
      }
      if (event.type !== 'cursor') return;
      const viewerSessionId = viewerSessionIdRef.current;
      if (viewerSessionId && event.sessionId && event.sessionId !== viewerSessionId) return;
      if (latestRef.current?.serial === event.cursor.serial) return;
      const keyword = psbStreamCursorKeyword(event.cursor);
      if (keyword === null) return;
      latestRef.current = {
        keyword,
        name: psbStreamCursorName(event.cursor),
        serial: event.cursor.serial,
      };
      if (insideRef.current) applyCursor();
    });

    canvas.addEventListener('pointerenter', onPointerEnter);
    stage.addEventListener('pointermove', onStagePointerMove);
    stage.addEventListener('pointerleave', onStagePointerLeave);
    return () => {
      unsubscribe();
      canvas.removeEventListener('pointerenter', onPointerEnter);
      stage.removeEventListener('pointermove', onStagePointerMove);
      stage.removeEventListener('pointerleave', onStagePointerLeave);
      reset();
    };
  }, [active, bridge, canvasRef, stageRef, viewerSessionIdRef]);
}
