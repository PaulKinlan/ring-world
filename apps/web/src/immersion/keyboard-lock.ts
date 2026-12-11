// Progressive Chrome Keyboard Lock (`navigator.keyboard.lock(['Escape'])`) controller (#4800).
// Locks Escape ONLY while both Fullscreen and Pointer Lock are active (with focus/visibility
// and no open modal or Clean View), so a brief Esc tap exits Pointer Lock and opens the in-game
// Options / pause overlay while keeping Fullscreen intact (holding Esc still exits Fullscreen).
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { IMMERSION_OPTIONS_OPEN_EVENT } from './preferences.ts';

export interface KeyboardLockApiLike {
  lock?(keyCodes?: readonly string[]): Promise<void> | void;
  unlock?(): void;
}

export interface KeyboardLockNavigatorLike {
  readonly keyboard?: KeyboardLockApiLike | null;
}

export interface AttachKeyboardLockOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly nav?: KeyboardLockNavigatorLike | null;
  readonly onOpenOptions?: () => void;
}

export interface KeyboardLockController {
  isSupported(): boolean;
  isLocked(): boolean;
  sync(): void;
  stop(): void;
}

const LOCK_KEYS: readonly string[] = ['Escape'];

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate host API / listener failures cleanly.
  }
}

function safeHasModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    return hasOpenModalDialog(doc);
  } catch {
    return false;
  }
}

function safeCleanView(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    return isCleanViewActive(doc);
  } catch {
    return false;
  }
}

function resolveEventTarget(ev: KeyboardEvent): EventTarget | null {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path) && path.length > 0) {
        return path[0] ?? ev.target;
      }
    } catch {
      // Ignore synthetic event composedPath errors.
    }
  }
  return ev.target;
}

function dispatchOpenOptions(doc: Document | null | undefined): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  const detail = { open: true };
  try {
    const ev =
      typeof CustomEvent === 'function'
        ? new CustomEvent(IMMERSION_OPTIONS_OPEN_EVENT, { detail })
        : ({ type: IMMERSION_OPTIONS_OPEN_EVENT, detail } as unknown as Event);
    doc.dispatchEvent(ev);
  } catch {
    // Isolate synthetic/restricted Document dispatch errors.
  }
}

/** True when the host exposes `navigator.keyboard.lock()`. */
export function isKeyboardLockSupported(
  nav: KeyboardLockNavigatorLike | null | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as KeyboardLockNavigatorLike)
    : null,
): boolean {
  return Boolean(nav?.keyboard && typeof nav.keyboard.lock === 'function');
}

/**
 * Coordinates `navigator.keyboard.lock(['Escape'])` across Fullscreen + Pointer Lock so quick
 * `Escape` presses open the in-game Options/pause dialog instead of exiting Fullscreen.
 */
export function attachKeyboardLock(
  app: Pick<App, 'exitPointerLock'> | null | undefined,
  opts: AttachKeyboardLockOptions = {},
): KeyboardLockController {
  const safeOpts: AttachKeyboardLockOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc === undefined ? (typeof document !== 'undefined' ? document : null) : safeOpts.doc;
  const win =
    safeOpts.win === undefined ? (typeof window !== 'undefined' ? window : null) : safeOpts.win;
  const nav: KeyboardLockNavigatorLike | null =
    safeOpts.nav === undefined
      ? typeof navigator !== 'undefined'
        ? (navigator as unknown as KeyboardLockNavigatorLike)
        : null
      : safeOpts.nav;

  let stopped = false;
  let windowFocused = true;
  if (doc && typeof doc.hasFocus === 'function') {
    try {
      windowFocused = doc.hasFocus();
    } catch {
      windowFocused = true;
    }
  }
  let lockHeld = false;
  let lockPending = false;
  let lockSeq = 0;

  const safeUnlock = (): void => {
    const kb = nav?.keyboard;
    if (!kb || typeof kb.unlock !== 'function') return;
    try {
      kb.unlock();
    } catch {
      // Ignore SecurityError / detached document errors on unlock.
    }
  };

  const shouldLockEscape = (): boolean => {
    if (stopped || !isKeyboardLockSupported(nav) || !doc) return false;
    if (!doc.fullscreenElement || !doc.pointerLockElement) return false;
    if (doc.visibilityState === 'hidden' || !windowFocused) return false;
    if (safeHasModal(doc) || safeCleanView(doc)) return false;
    return true;
  };

  const releaseLock = (): void => {
    if (!lockHeld && !lockPending) return;
    lockSeq += 1;
    lockHeld = false;
    lockPending = false;
    safeUnlock();
  };

  const syncLock = (): void => {
    const want = shouldLockEscape();
    if (!want) {
      releaseLock();
      return;
    }
    if (lockHeld || lockPending) return;
    const kb = nav?.keyboard;
    if (!kb || typeof kb.lock !== 'function') return;
    const seq = ++lockSeq;
    lockPending = true;
    try {
      const res = kb.lock(LOCK_KEYS);
      if (isThenable(res)) {
        Promise.resolve(res).then(
          () => {
            if (stopped || seq !== lockSeq || !shouldLockEscape()) {
              lockPending = false;
              lockHeld = false;
              safeUnlock();
              return;
            }
            lockPending = false;
            lockHeld = true;
            safeCall(() => obs.event('input.keyboard_lock', { locked: true }));
          },
          () => {
            if (seq === lockSeq) {
              lockPending = false;
              lockHeld = false;
            }
          },
        );
      } else {
        lockPending = false;
        lockHeld = true;
        safeCall(() => obs.event('input.keyboard_lock', { locked: true }));
      }
    } catch {
      if (seq === lockSeq) {
        lockPending = false;
        lockHeld = false;
      }
    }
  };

  const safeExitPointerLock = (): void => {
    if (typeof app?.exitPointerLock === 'function') {
      safeCall(() => app.exitPointerLock());
    }
    if (doc?.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      safeCall(() => doc.exitPointerLock());
    }
  };

  const onStateChange = (): void => {
    if (stopped) return;
    syncLock();
  };

  const onBlur = (): void => {
    if (stopped) return;
    windowFocused = false;
    syncLock();
  };

  const onFocus = (): void => {
    if (stopped) return;
    windowFocused = true;
    syncLock();
  };

  const onOptionsEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail as
      | { readonly open?: unknown }
      | undefined;
    if (detail?.open === true) {
      const hadLock = lockHeld || lockPending || Boolean(doc?.pointerLockElement);
      releaseLock();
      if (hadLock) safeExitPointerLock();
      return;
    }
    syncLock();
  };

  const onEscapeCapture = (ev: KeyboardEvent): void => {
    if (stopped || !ev || !doc) return;
    if (ev.key !== 'Escape' && ev.code !== 'Escape') return;
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return;
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    if (!doc.fullscreenElement) return;
    if (!lockHeld && !lockPending && !doc.pointerLockElement) return;
    if (safeHasModal(doc) || safeCleanView(doc)) return;
    if (isEditableKeyTarget(resolveEventTarget(ev), doc)) return;

    ev.preventDefault?.();
    releaseLock();
    safeExitPointerLock();
    safeCall(() => safeOpts.onOpenOptions?.());
    dispatchOpenOptions(doc);
    safeCall(() => obs.event('input.keyboard_lock.escape_menu', { fullscreen: true }));
  };

  const removers: Array<() => void> = [];
  const listen = (
    target:
      | {
          addEventListener?: (
            type: string,
            fn: EventListener,
            options?: boolean | AddEventListenerOptions,
          ) => void;
          removeEventListener?: (
            type: string,
            fn: EventListener,
            options?: boolean | EventListenerOptions,
          ) => void;
        }
      | null
      | undefined,
    type: string,
    fn: EventListener,
    capture = false,
  ): void => {
    if (!target || typeof target.addEventListener !== 'function') return;
    try {
      target.addEventListener(type, fn, capture);
      removers.push(() => {
        try {
          target.removeEventListener?.(type, fn, capture);
        } catch {
          // Ignore listener removal failures on synthetic/torn-down hosts.
        }
      });
    } catch {
      // Ignore attach failures on minimal host stubs.
    }
  };

  listen(doc, 'fullscreenchange', onStateChange);
  listen(doc, 'pointerlockchange', onStateChange);
  listen(doc, 'visibilitychange', onStateChange);
  listen(doc, IMMERSION_OPTIONS_OPEN_EVENT, onOptionsEvent);
  listen(win, 'blur', onBlur);
  listen(win, 'focus', onFocus);
  listen(win, 'keydown', onEscapeCapture as EventListener, true);

  syncLock();

  return {
    isSupported: () => isKeyboardLockSupported(nav),
    isLocked: () => lockHeld,
    sync: () => {
      if (!stopped) syncLock();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      releaseLock();
      for (const off of removers.splice(0).reverse()) {
        off();
      }
    },
  };
}
