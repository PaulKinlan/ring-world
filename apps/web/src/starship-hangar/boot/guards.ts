// Keyboard Escape guard, trigger focus restoration, and clipboard fallback helpers.
import type { KeyboardGuardDocumentLike } from '../../keyboard-guards.ts';
import { isHangarCleanViewActive } from '../model.ts';

export function createDialogEscapeGuardDoc(
  doc: Document,
  ownDialog: HTMLDialogElement | null,
): KeyboardGuardDocumentLike {
  return {
    get activeElement() {
      return doc.activeElement;
    },
    get documentElement() {
      return doc.documentElement;
    },
    querySelector(selector: string) {
      if (selector === 'dialog[open]') {
        if (typeof doc.querySelectorAll === 'function') {
          try {
            const openDialogs = Array.from(doc.querySelectorAll('dialog[open]'));
            if (openDialogs.length === 0) return null;
            const top = openDialogs[openDialogs.length - 1];
            return top && top !== ownDialog ? top : null;
          } catch {
            // Fall through to querySelector.
          }
        }
        const found = typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
        return found && found !== ownDialog ? found : null;
      }
      if (selector.includes('aria-modal') && typeof doc.querySelectorAll === 'function') {
        try {
          const modals = Array.from(doc.querySelectorAll(selector));
          for (const modal of modals) {
            if (modal !== ownDialog) return modal;
          }
          return null;
        } catch {
          // Fall through to querySelector.
        }
      }
      if (typeof doc.querySelector !== 'function') return null;
      const found = doc.querySelector(selector);
      if (selector.includes('aria-modal') && found === ownDialog) return null;
      return found;
    },
  };
}

export function focusTriggerIfVisible(
  doc: Document | undefined,
  win: Window | undefined,
  trigger: HTMLButtonElement | null,
): void {
  if (!doc || !trigger || isHangarCleanViewActive(doc)) return;
  if (typeof trigger.focus !== 'function' || trigger.disabled) return;
  if ('isConnected' in trigger && trigger.isConnected === false) return;
  if (typeof trigger.closest === 'function' && trigger.closest('[hidden], [inert], .aw-clean')) {
    return;
  }
  if (win && typeof win.getComputedStyle === 'function') {
    try {
      const cs = win.getComputedStyle(trigger);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
    } catch {
      // Ignore synthetic style errors in unit tests.
    }
  }
  try {
    trigger.focus();
  } catch {
    // Ignore focus restrictions on detached or test nodes.
  }
}

export async function defaultCopyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(text);
  }
}
