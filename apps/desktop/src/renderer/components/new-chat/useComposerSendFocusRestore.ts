import { useCallback, useEffect, useRef } from 'react';

import { isInteractiveFocusedElement } from './composerBlankPointerFocus';
import {
  isConfirmDialogOpen,
  subscribeConfirmDialogSettled,
} from '@/lib/confirmDialogKeyboardGuard';

export interface ComposerFocusEditor {
  readonly isDestroyed: boolean;
  readonly isEditable: boolean;
  readonly isFocused: boolean;
  readonly view: { readonly dom: HTMLElement };
  readonly commands: {
    focus: (
      position: null,
      options?: { scrollIntoView?: boolean },
    ) => unknown;
  };
}

interface PendingComposerFocusRestore {
  readonly editor: ComposerFocusEditor;
  readonly focusAnchor: Element | null;
}

export function hasFocusMovedToInteractiveElement(
  focusAnchor: Element | null,
  editorDom: HTMLElement,
): boolean {
  const activeElement = editorDom.ownerDocument.activeElement;
  if (
    !activeElement ||
    activeElement === editorDom.ownerDocument.body ||
    activeElement === editorDom.ownerDocument.documentElement
  ) {
    return false;
  }
  if (activeElement === focusAnchor) return false;
  if (editorDom.contains(activeElement)) return false;
  return isInteractiveFocusedElement(activeElement);
}

export function hasNonCollapsedSelectionOutsideComposer(editorDom: HTMLElement): boolean {
  const selection = editorDom.ownerDocument.getSelection?.() ?? null;
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode) return false;
  return !editorDom.contains(anchorNode) || !editorDom.contains(focusNode);
}

export function useComposerSendFocusRestore(
  editor: ComposerFocusEditor | null,
  composerTypingLocked: boolean,
): () => void {
  const pendingRestoreRef = useRef<PendingComposerFocusRestore | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const editorDom = editor.view.dom;
    const ownerDocument = editorDom.ownerDocument;
    const cancelRestoreForOutsidePointer = (event: PointerEvent) => {
      const pendingRestore = pendingRestoreRef.current;
      if (!pendingRestore || pendingRestore.editor !== editor) return;
      const target = event.target;
      if (target instanceof Node && editorDom.contains(target)) return;
      pendingRestoreRef.current = null;
    };

    ownerDocument.addEventListener('pointerdown', cancelRestoreForOutsidePointer, true);
    return () => {
      ownerDocument.removeEventListener('pointerdown', cancelRestoreForOutsidePointer, true);
    };
  }, [editor]);

  useEffect(() => {
    if (!editor || composerTypingLocked) return;

    const pendingRestore = pendingRestoreRef.current;
    if (!pendingRestore) return;
    if (pendingRestore.editor !== editor) {
      pendingRestoreRef.current = null;
      return;
    }

    let cancelled = false;
    let frame = 0;
    let unsubscribeSettled: (() => void) | undefined;

    const attemptRestore = () => {
      if (cancelled || pendingRestoreRef.current !== pendingRestore) return;
      if (editor.isDestroyed) {
        pendingRestoreRef.current = null;
        return;
      }
      if (!editor.isEditable) return;
      if (editor.isFocused) {
        pendingRestoreRef.current = null;
        return;
      }
      if (isConfirmDialogOpen()) {
        unsubscribeSettled?.();
        unsubscribeSettled = subscribeConfirmDialogSettled(scheduleRestore);
        return;
      }
      unsubscribeSettled?.();
      unsubscribeSettled = undefined;
      if (
        hasFocusMovedToInteractiveElement(pendingRestore.focusAnchor, editor.view.dom) ||
        hasNonCollapsedSelectionOutsideComposer(editor.view.dom)
      ) {
        pendingRestoreRef.current = null;
        return;
      }

      pendingRestoreRef.current = null;
      editor.commands.focus(null, { scrollIntoView: false });
    };

    const scheduleRestore = () => {
      if (cancelled) return;
      frame = window.requestAnimationFrame(attemptRestore);
    };

    scheduleRestore();

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      unsubscribeSettled?.();
    };
  }, [composerTypingLocked, editor]);

  return useCallback(() => {
    if (pendingRestoreRef.current && pendingRestoreRef.current.editor === editor) {
      return;
    }
    pendingRestoreRef.current =
      editor && !editor.isDestroyed && editor.isFocused
        ? { editor, focusAnchor: editor.view.dom.ownerDocument.activeElement }
        : null;
  }, [editor]);
}
