import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import type { App } from '../../app.ts';
import { isSharedRoutePath } from '../../base-path.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import { AGENT_EXPLORER_HOTKEY_CODE } from '../types.ts';

export function prefersReducedMotion(win: Window | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  return isSharedRoutePath(pathname);
}

export function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate hook, DOM, and teardown failures.
  }
}

export function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Fake DOMs in unit tests or locked frames may throw on classList access.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    return doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

export function hasOpenModalOrAriaDialog(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore errors from incomplete test Document mocks.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

function isEditableRoleElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof (target as Element).getAttribute !== 'function') return false;
  try {
    const role = (target as Element).getAttribute('role')?.toLowerCase();
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

export function isAnyEditableTarget(e: KeyboardEvent, doc: Document | undefined): boolean {
  if (isEditableKeyTarget(e.target) || isEditableRoleElement(e.target)) return true;
  try {
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          const item = path[i];
          if (item && (isEditableKeyTarget(item) || isEditableRoleElement(item))) {
            return true;
          }
        }
      }
    }
  } catch {
    // Ignore errors from synthetic events without full composedPath support.
  }
  try {
    const activeEl = doc?.activeElement;
    if (activeEl && (isEditableKeyTarget(activeEl) || isEditableRoleElement(activeEl))) {
      return true;
    }
  } catch {
    // Ignore errors from restricted or mock Document.activeElement.
  }
  return false;
}

export function shouldToggleAgentExplorerKey(
  e: KeyboardEvent | null | undefined,
  doc?: Document,
): boolean {
  if (!e) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== AGENT_EXPLORER_HOTKEY_CODE) return false;
  if (isAnyEditableTarget(e, doc)) return false;
  if (doc && (hasOpenModalOrAriaDialog(doc) || isCleanViewActive(doc))) return false;
  return true;
}

export function safeRingKey(spec: RingSpec): string {
  try {
    return computeRingKey(spec);
  } catch {
    return 'ring-unknown';
  }
}

export function readPlayerPos(app: App): RingPos {
  try {
    const live = app?.readLiveView?.();
    if (live?.pos && typeof live.pos === 'object' && !Array.isArray(live.pos)) return live.pos;
  } catch {
    // Fall back to cached snapshot if readLiveView throws.
  }
  try {
    const cur = app?.readCurrentView?.();
    if (cur?.pos && typeof cur.pos === 'object' && !Array.isArray(cur.pos)) return cur.pos;
  } catch {
    // Fall back to default spawn pose if readCurrentView throws.
  }
  return { ts0: 0, s: 0, u: 0, h: 1.65 };
}

export function createButton(doc: Document, label: string, className: string): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}
