// Connects the lazy Arch Lens Survey Reticle Inspector to App (`?flags=arch-lens`, #2330).
import type { RingSpec } from '@arcward/core';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type ArchLensTargetId,
  evaluateArchLens,
  loadArchLensPrefs,
  saveArchLensPrefs,
} from './model.ts';
import { type ArchLensUiHandle, createArchLensUi } from './ui.ts';

export const ARCH_LENS_FLAG = 'arch-lens';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') != null) return true;
    } catch {
      // Fall through cleanly if querySelector throws.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

function isTargetEditable(
  e: { target?: EventTarget | null; composedPath?: () => readonly EventTarget[] },
  doc: Document | null | undefined,
): boolean {
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

export type ArchLensHotkeyEvent = Pick<
  KeyboardEvent,
  | 'defaultPrevented'
  | 'repeat'
  | 'isComposing'
  | 'keyCode'
  | 'altKey'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'code'
  | 'target'
> & { composedPath?: () => readonly EventTarget[] };

/**
 * Collision-free hotkey guard for `Alt+Shift+X` (`KeyX` belongs to world-markings & orbital brake).
 * Protects IME (`keyCode === 229` / `isComposing`), Shadow DOM editable inputs, modals, and `.aw-clean`.
 */
export function shouldIgnoreArchLensHotkey(
  e: ArchLensHotkeyEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyX') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return isTargetEditable(e, doc);
}

/**
 * Scoped `Escape` guard when Arch Lens panel/trigger holds focus.
 */
export function shouldIgnoreArchLensEscape(
  e: ArchLensHotkeyEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'Escape') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return isTargetEditable(e, doc);
}

export interface AttachArchLensOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface ArchLensHandle {
  readonly ui: ArchLensUiHandle;
  toggle(visible?: boolean): void;
  selectTarget(targetId: ArchLensTargetId): void;
  refresh(): void;
  stop(): void;
}

export function attachArchLens(app: App, opts: AttachArchLensOptions = {}): ArchLensHandle {
  const safeOpts: AttachArchLensOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const rafFn =
    safeOpts.raf ??
    (typeof win?.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : undefined);
  const cancelRafFn =
    safeOpts.cancelRaf ??
    (typeof win?.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : undefined);

  let stopped = false;
  let visible = Boolean(safeOpts.initialVisible);
  let activeSpec: RingSpec | undefined = app?.spec;
  let initialCur: AppViewSnapshot | null | undefined;
  try {
    initialCur = app?.readCurrentView?.();
  } catch {
    initialCur = undefined;
  }
  let latestView: AppViewSnapshot = initialCur ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 1.7 },
    look: [0, 0.35],
    timeS: 0,
    mode: 'walk',
  };

  let selectedTargetId: ArchLensTargetId = loadArchLensPrefs(safeOpts.storage).selectedTargetId;
  let rafId: number | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const ui = createArchLensUi({
    doc,
    initialOpen: visible,
    onSelectTarget(nextTargetId) {
      selectTarget(nextTargetId);
    },
    onToggleOpen() {
      toggle();
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(): void {
    if (stopped) return;
    let live: ReturnType<NonNullable<App['readLiveView']>> | null | undefined;
    try {
      live = app?.readLiveView?.();
    } catch {
      live = undefined;
    }
    if (live) {
      latestView = {
        pos: live.pos,
        look: live.look,
        timeS: latestView.timeS,
        mode: latestView.mode,
      };
    } else {
      let cur: AppViewSnapshot | null | undefined;
      try {
        cur = app?.readCurrentView?.();
      } catch {
        cur = undefined;
      }
      if (cur) latestView = cur;
    }
    if (app?.spec) activeSpec = app.spec;
    const snapshot = evaluateArchLens(
      activeSpec,
      latestView.pos,
      latestView.look,
      latestView.timeS,
      selectedTargetId,
    );
    ui.render(snapshot);
  }

  function scheduleLoop(): void {
    if (stopped || !visible || isDocHidden() || !rafFn || rafId !== undefined) return;
    rafId = rafFn(() => {
      rafId = undefined;
      if (stopped || !visible || isDocHidden()) return;
      refresh();
      scheduleLoop();
    });
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      cancelRafFn(rafId);
    }
    rafId = undefined;
  }

  function toggle(next?: boolean): void {
    if (stopped) return;
    const nextVisible = next === undefined ? !visible : Boolean(next);
    if (nextVisible === visible) return;
    visible = nextVisible;
    ui.setOpen(visible);
    if (visible) {
      refresh();
      scheduleLoop();
    } else {
      cancelLoop();
    }
  }

  function selectTarget(targetId: ArchLensTargetId): void {
    if (stopped) return;
    selectedTargetId = targetId;
    saveArchLensPrefs({ selectedTargetId }, safeOpts.storage);
    refresh();
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (!shouldIgnoreArchLensHotkey(e, doc)) {
      e.preventDefault();
      toggle();
      return;
    }
    if (visible && !shouldIgnoreArchLensEscape(e, doc)) {
      const focusTarget =
        e.target ??
        (doc as { activeElement?: EventTarget | null } | undefined)?.activeElement ??
        null;
      if (ui.containsNode(focusTarget)) {
        e.preventDefault();
        toggle(false);
      }
    }
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else if (visible) {
      refresh();
      scheduleLoop();
    }
  };

  win?.addEventListener?.('keydown', onKeyDown, true);
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next: AppRingUpdate) => {
      if (stopped) return;
      activeSpec = next.spec;
      latestView = {
        pos: next.spawn,
        look: next.look,
        timeS: next.timeS,
        mode: next.mode,
      };
      refresh();
    });
  } catch {
    unsubRing = undefined;
  }

  if (visible) {
    refresh();
    scheduleLoop();
  }

  return {
    ui,
    toggle,
    selectTarget,
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      win?.removeEventListener?.('keydown', onKeyDown, true);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors on ring listeners.
      }
      unsubRing = undefined;
      ui.destroy();
    },
  };
}
