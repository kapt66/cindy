import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';

export type PsbWorkspaceListRole = 'radiogroup' | 'listbox';

export interface PsbWorkspaceListKeyboardOptions {
  readonly role: PsbWorkspaceListRole;
  readonly ariaLabel: string;
  readonly itemCount: number;
  readonly isEnabled: (index: number) => boolean;
  readonly selectedIndex: number;
  readonly onMoveFocus: (index: number) => void;
}

export interface PsbWorkspaceListKeyboard {
  readonly containerProps: {
    readonly role: PsbWorkspaceListRole;
    readonly 'aria-label': string;
    readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
  getItemProps(index: number): {
    readonly role: 'radio' | 'option';
    readonly tabIndex: number;
    readonly 'aria-checked'?: boolean;
    readonly 'aria-selected'?: boolean;
    readonly ref: (element: HTMLButtonElement | null) => void;
    readonly onFocus: () => void;
  };
  readonly noteActivated: (index: number) => void;
}

function firstEnabledIndex(
  itemCount: number,
  isEnabled: (index: number) => boolean,
): number {
  for (let index = 0; index < itemCount; index += 1) {
    if (isEnabled(index)) return index;
  }
  return -1;
}

function stepEnabledIndex(
  from: number,
  direction: 1 | -1,
  itemCount: number,
  isEnabled: (index: number) => boolean,
): number {
  if (itemCount <= 0) return -1;
  let index = from;
  for (let step = 0; step < itemCount; step += 1) {
    index = (index + direction + itemCount) % itemCount;
    if (isEnabled(index)) return index;
  }
  return -1;
}

export function psbWorkspaceKeyboardTarget(
  key: string,
  from: number,
  options: {
    readonly itemCount: number;
    readonly isEnabled: (index: number) => boolean;
  },
): number | null {
  const { itemCount, isEnabled } = options;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return stepEnabledIndex(from < 0 ? -1 : from, 1, itemCount, isEnabled);
    case 'ArrowUp':
    case 'ArrowLeft':
      return stepEnabledIndex(from < 0 ? 0 : from, -1, itemCount, isEnabled);
    case 'Home':
      return firstEnabledIndex(itemCount, isEnabled);
    case 'End': {
      for (let index = itemCount - 1; index >= 0; index -= 1) {
        if (isEnabled(index)) return index;
      }
      return -1;
    }
    default:
      return null;
  }
}

export function usePsbWorkspaceListKeyboard(
  options: PsbWorkspaceListKeyboardOptions,
): PsbWorkspaceListKeyboard {
  const { role, ariaLabel, itemCount, isEnabled, selectedIndex, onMoveFocus } = options;
  const elementsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  useEffect(() => {
    setFocusedIndex(null);
  }, [selectedIndex]);

  useEffect(() => {
    setFocusedIndex((current) =>
      current !== null && current < itemCount ? current : null,
    );
  }, [itemCount]);

  const fallbackIndex = firstEnabledIndex(itemCount, isEnabled);
  const baseIndex = isEnabled(selectedIndex) ? selectedIndex : fallbackIndex;
  const tabStopIndex =
    focusedIndex !== null && focusedIndex < itemCount && isEnabled(focusedIndex)
      ? focusedIndex
      : baseIndex;

  const focusIndex = useCallback(
    (index: number) => {
      if (index < 0) return;
      setFocusedIndex(index);
      elementsRef.current[index]?.focus();
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const target = psbWorkspaceKeyboardTarget(event.key, tabStopIndex, {
        itemCount,
        isEnabled,
      });
      if (target === null || target < 0) return;
      event.preventDefault();
      onMoveFocus(target);
      focusIndex(target);
    },
    [focusIndex, isEnabled, itemCount, onMoveFocus, tabStopIndex],
  );

  const noteActivated = useCallback((index: number) => {
    setFocusedIndex(index);
  }, []);

  const getItemProps = useCallback(
    (index: number) => ({
      role: role === 'radiogroup' ? ('radio' as const) : ('option' as const),
      tabIndex: index === tabStopIndex ? 0 : -1,
      ...(role === 'radiogroup'
        ? { 'aria-checked': index === selectedIndex }
        : { 'aria-selected': index === selectedIndex }),
      ref: (element: HTMLButtonElement | null) => {
        elementsRef.current[index] = element;
      },
      onFocus: () => setFocusedIndex(index),
    }),
    [role, selectedIndex, tabStopIndex],
  );

  return {
    containerProps: { role, 'aria-label': ariaLabel, onKeyDown: handleKeyDown },
    getItemProps,
    noteActivated,
  };
}
