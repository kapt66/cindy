import { useCallback, useEffect, useState, type RefObject } from 'react';

export interface FullscreenControls {
  readonly isFullscreen: boolean;
  readonly toggle: () => Promise<boolean>;
}

export function useFullscreen(stageRef: RefObject<HTMLElement | null>): FullscreenControls {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onChange = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onChange);
    onChange();
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [stageRef]);

  const toggle = useCallback(async (): Promise<boolean> => {
    if (typeof document === 'undefined') return false;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen?.();
        return false;
      }
      const stage = stageRef.current;
      if (stage && typeof stage.requestFullscreen === 'function') {
        await stage.requestFullscreen();
        return true;
      }
    } catch {
    }
    return false;
  }, [stageRef]);

  return { isFullscreen, toggle };
}
