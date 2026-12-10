// Runtime for `?flags=interaction-v2`:
// 1. Drag-first trackpad mode (single click never traps cursor; double-click canvas or press L
//    to toggle FPS Pointer Lock).
// 2. Subtle persistent center aim dot while unlocked (hidden in pointer lock, Clean View, modals).
// 3. Double-tap Space (<= 280 ms) to toggle Walk <-> Fly cleanly.
// 4. Auto-Walk / Cruise toggle via `V` (or pill button), releasing cleanly on `S`, `V`, blur,
//    modal open, Clean View, or teardown.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';

/** Maximum interval (ms) between two distinct non-repeat Space presses to toggle Walk <-> Fly. */
export const DOUBLE_SPACE_WINDOW_MS = 280;

export interface AttachInteractionV2Options {
  /** Override double-tap Space threshold (ms; default 280). */
  doubleSpaceMs?: number;
  /** Monotonic clock override for deterministic tests. */
  now?: () => number;
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const ce = el.getAttribute?.('contenteditable')?.toLowerCase();
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  const role = el.getAttribute?.('role')?.toLowerCase();
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'file' &&
      type !== 'color' &&
      type !== 'image'
    );
  }
  return false;
}

function isInteractiveButtonTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = el.tagName?.toUpperCase();
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'INPUT' || tag === 'SELECT') {
    return true;
  }
  const role = el.getAttribute?.('role')?.toLowerCase();
  if (
    role === 'button' ||
    role === 'link' ||
    role === 'menuitem' ||
    role === 'tab' ||
    role === 'switch'
  ) {
    return true;
  }
  if (typeof el.closest === 'function') {
    return el.closest('button, a[href], summary, [role="button"], [role="link"]') !== null;
  }
  return false;
}

export type DocGuardSnapshot = {
  readonly activeElement?: Element | null;
  readonly pointerLockElement?: Element | null;
  readonly visibilityState?: string;
  readonly documentElement?: { readonly classList?: { contains(token: string): boolean } } | null;
  readonly body?: { readonly classList?: { contains(token: string): boolean } } | null;
  readonly querySelector?: (selector: string) => Element | null;
};

function getDoc(doc?: DocGuardSnapshot): DocGuardSnapshot | undefined {
  return doc ?? (typeof document !== 'undefined' ? document : undefined);
}

export function hasOpenModal(doc?: DocGuardSnapshot): boolean {
  const d = getDoc(doc);
  if (!d || typeof d.querySelector !== 'function') return false;
  try {
    if (d.querySelector('dialog[open]') !== null) return true;
  } catch {
    // Isolate non-standard querySelector mocks.
  }
  try {
    return d.querySelector('[aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

export function isCleanView(doc?: DocGuardSnapshot): boolean {
  const d = getDoc(doc);
  if (!d) return false;
  try {
    if (d.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard documentElement mocks.
  }
  try {
    if (d.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard body mocks.
  }
  if (typeof d.querySelector === 'function') {
    try {
      if (d.querySelector('.aw-ui.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector failures.
    }
    try {
      if (d.querySelector('.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector failures.
    }
  }
  return false;
}

export type InteractionV2KeyAction =
  | 'ignore'
  | 'toggle-cruise'
  | 'cancel-cruise'
  | 'toggle-lock'
  | 'space-tap';

/**
 * Classifies a `keydown` event for `?flags=interaction-v2`, enforcing IME composition,
 * Shadow DOM `composedPath()` editable targets, open modal, and Clean View safety.
 */
export function resolveInteractionV2Key(
  ev: Pick<
    KeyboardEvent,
    | 'key'
    | 'code'
    | 'defaultPrevented'
    | 'repeat'
    | 'ctrlKey'
    | 'metaKey'
    | 'altKey'
    | 'shiftKey'
    | 'target'
  > & {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly composedPath?: () => EventTarget[];
  },
  cruising: boolean,
  doc?: DocGuardSnapshot,
): InteractionV2KeyAction {
  if (!ev || typeof ev !== 'object') return 'ignore';
  if (ev.repeat || ev.isComposing || ev.keyCode === 229 || ev.ctrlKey || ev.metaKey || ev.altKey) {
    return 'ignore';
  }
  const d = getDoc(doc);
  let composedPath: EventTarget[] = [];
  if (typeof ev.composedPath === 'function') {
    try {
      const raw = ev.composedPath();
      if (Array.isArray(raw)) composedPath = raw;
    } catch {
      composedPath = [];
    }
  }
  if (
    isEditableTarget(ev.target) ||
    composedPath.some((node) => isEditableTarget(node)) ||
    isEditableTarget(d?.activeElement ?? null)
  ) {
    return 'ignore';
  }
  if (hasOpenModal(d) || isCleanView(d)) {
    return 'ignore';
  }
  if (ev.shiftKey) return 'ignore';

  // Brake-cruise (`S`/`ArrowDown`) and double-tap `Space` observe movement keys that `@arcward/input`
  // itself marks `defaultPrevented = true` on `window`, so they intentionally run after `startInput`.
  if (
    cruising &&
    (ev.code === 'KeyS' || ev.code === 'ArrowDown' || ev.key === 's' || ev.key === 'S')
  ) {
    return 'cancel-cruise';
  }
  if (ev.code === 'Space' || ev.key === ' ') {
    if (
      isInteractiveButtonTarget(ev.target) ||
      composedPath.some((node) => isInteractiveButtonTarget(node))
    ) {
      return 'ignore';
    }
    return 'space-tap';
  }

  if (ev.defaultPrevented) return 'ignore';

  if (ev.code === 'KeyV' || ev.key === 'v' || ev.key === 'V') {
    return 'toggle-cruise';
  }
  if (ev.code === 'KeyL' || ev.key === 'l' || ev.key === 'L') {
    return 'toggle-lock';
  }
  return 'ignore';
}

/** Pure double-tap Space detector returning `{ toggled, nextLastMs }`. */
export function stepDoubleSpace(
  lastTapMs: number,
  nowMs: number,
  windowMs = DOUBLE_SPACE_WINDOW_MS,
): { readonly toggled: boolean; readonly nextLastMs: number } {
  if (!Number.isFinite(nowMs)) return { toggled: false, nextLastMs: -1 };
  const safeWindow = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : DOUBLE_SPACE_WINDOW_MS;
  if (lastTapMs >= 0 && nowMs >= lastTapMs && nowMs - lastTapMs <= safeWindow) {
    return { toggled: true, nextLastMs: -1 };
  }
  return { toggled: false, nextLastMs: nowMs };
}

export const INTERACTION_V2_STYLE_ID = 'aw-interaction-v2-style';
const iv2StyleRefCounts = new WeakMap<Document, number>();

export const INTERACTION_V2_CSS = `
.aw-iv2-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  width: 6px;
  height: 6px;
  margin: -3px 0 0 -3px;
  border-radius: 50%;
  background: rgba(248, 250, 252, 0.52);
  box-shadow: 0 0 0 1px rgba(10, 13, 20, 0.65);
  pointer-events: none;
  z-index: 8;
}
.aw-iv2-reticle[hidden] { display: none; }
.aw-iv2-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  max-width: calc(100dvw - 20px);
  box-sizing: border-box;
  border-radius: 999px;
  border: 1px solid rgba(248, 250, 252, 0.28);
  background: rgba(10, 13, 20, 0.84);
  color: #f3f6fb;
  font: 500 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  backdrop-filter: blur(6px);
}
.aw-iv2-pill[hidden] { display: none; }
html.aw-clean .aw-iv2-reticle,
body.aw-clean .aw-iv2-reticle,
.aw-clean .aw-iv2-reticle,
.aw-ui.aw-clean .aw-iv2-reticle,
body:has(.aw-ui.aw-clean) .aw-iv2-reticle,
html.aw-clean .aw-iv2-pill,
body.aw-clean .aw-iv2-pill,
.aw-clean .aw-iv2-pill,
.aw-ui.aw-clean .aw-iv2-pill,
body:has(.aw-ui.aw-clean) .aw-iv2-pill {
  display: none;
}
.aw-iv2-btn {
  appearance: none;
  border: 1px solid rgba(248, 250, 252, 0.26);
  background: rgba(255, 255, 255, 0.08);
  color: #f3f6fb;
  border-radius: 999px;
  padding: 5px 10px;
  min-height: 28px;
  font: 600 12px/1.1 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
}
.aw-iv2-btn[aria-pressed="true"] {
  background: rgba(255, 200, 114, 0.92);
  border-color: #ffc872;
  color: #0a0d14;
}
.aw-iv2-btn:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (max-width: 680px) {
  .aw-iv2-btn {
    min-height: 36px;
    padding: 6px 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-iv2-pill,
  .aw-iv2-pill * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-iv2-reticle {
    forced-color-adjust: auto;
    background: CanvasText;
    box-shadow: none;
  }
  .aw-iv2-pill,
  .aw-iv2-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-iv2-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: HighlightText;
  }
  .aw-iv2-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

/** Attaches the `?flags=interaction-v2` runtime once `app.started` resolves. */
export function attachInteractionV2(app: App, opts: AttachInteractionV2Options = {}): () => void {
  const safeOpts: AttachInteractionV2Options =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doubleSpaceMs =
    typeof safeOpts.doubleSpaceMs === 'number' &&
    Number.isFinite(safeOpts.doubleSpaceMs) &&
    safeOpts.doubleSpaceMs > 0
      ? safeOpts.doubleSpaceMs
      : DOUBLE_SPACE_WINDOW_MS;
  const nowFn = typeof safeOpts.now === 'function' ? safeOpts.now : () => performance.now();

  let disposed = false;
  let cruising = false;
  let currentMode: 'walk' | 'fly' =
    Array.isArray(app?.flags) && app.flags.includes('fly') ? 'fly' : 'walk';
  let lastSpaceTapMs = -1;
  let styleEl: HTMLStyleElement | null = null;
  let styleDoc: Document | null = null;
  let reticleEl: HTMLDivElement | null = null;
  let pillEl: HTMLDivElement | null = null;
  let cruiseBtn: HTMLButtonElement | null = null;
  let lockBtn: HTMLButtonElement | null = null;
  let shellObserver: MutationObserver | null = null;
  let offRing: (() => void) | undefined;
  const syntheticEvents = new WeakSet<Event>();

  const isLocked = (): boolean =>
    typeof document !== 'undefined' && document.pointerLockElement != null;

  const dispatchSyntheticW = (type: 'keydown' | 'keyup') => {
    if (typeof window === 'undefined' || typeof KeyboardEvent === 'undefined') return;
    const ev = new KeyboardEvent(type, {
      code: 'KeyW',
      key: 'w',
      bubbles: false,
      cancelable: true,
    });
    syntheticEvents.add(ev);
    window.dispatchEvent(ev);
  };

  const syncUi = () => {
    const locked = isLocked();
    const blocked = hasOpenModal() || isCleanView();
    if (reticleEl) {
      const nextHidden = locked || blocked;
      if (reticleEl.hidden !== nextHidden) reticleEl.hidden = nextHidden;
    }
    if (cruiseBtn) {
      const pressed = cruising ? 'true' : 'false';
      if (cruiseBtn.getAttribute('aria-pressed') !== pressed) {
        cruiseBtn.setAttribute('aria-pressed', pressed);
      }
      const label = cruising ? 'Cruising (V)' : 'Cruise (V)';
      if (cruiseBtn.textContent !== label) cruiseBtn.textContent = label;
    }
    if (lockBtn) {
      const pressed = locked ? 'true' : 'false';
      if (lockBtn.getAttribute('aria-pressed') !== pressed) {
        lockBtn.setAttribute('aria-pressed', pressed);
      }
      const label = locked ? 'Unlock (L)' : 'Lock (L)';
      if (lockBtn.textContent !== label) lockBtn.textContent = label;
    }
  };

  const setCruise = (next: boolean) => {
    if (disposed && next) return;
    if (cruising === next) return;
    cruising = next;
    try {
      dispatchSyntheticW(cruising ? 'keydown' : 'keyup');
    } catch {
      // Isolate synthetic dispatch failures.
    }
    try {
      obs.event('interaction_v2.cruise', { active: cruising });
    } catch {
      // Isolate telemetry failures.
    }
    syncUi();
  };

  const toggleMode = () => {
    if (disposed || !app?.sim) return;
    let liveMode: string | undefined;
    try {
      liveMode = app.readCurrentView?.()?.mode;
    } catch {
      liveMode = undefined;
    }
    if (liveMode === 'walk' || liveMode === 'fly') currentMode = liveMode;
    const next: 'walk' | 'fly' = currentMode === 'fly' ? 'walk' : 'fly';
    currentMode = next;
    try {
      app.sim.send({ v: 1, type: 'setMode', mode: next });
    } catch {
      // Isolate sim send failures.
    }
    try {
      obs.event('interaction_v2.double_space_mode', { mode: next });
    } catch {
      // Isolate telemetry failures.
    }
  };

  const togglePointerLock = () => {
    if (disposed || hasOpenModal() || isCleanView()) return;
    try {
      if (isLocked()) {
        app.exitPointerLock();
      } else {
        app.input?.requestPointerLock();
      }
    } catch {
      // Isolate pointer-lock rejections.
    }
    syncUi();
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (disposed || syntheticEvents.has(ev)) return;
    const action = resolveInteractionV2Key(ev, cruising);
    if (action === 'ignore') {
      if (ev.code !== 'Space' && !ev.repeat) lastSpaceTapMs = -1;
      return;
    }
    if (action === 'toggle-cruise') {
      lastSpaceTapMs = -1;
      ev.preventDefault();
      setCruise(!cruising);
      return;
    }
    if (action === 'cancel-cruise') {
      lastSpaceTapMs = -1;
      setCruise(false);
      return;
    }
    if (action === 'toggle-lock') {
      lastSpaceTapMs = -1;
      ev.preventDefault();
      togglePointerLock();
      return;
    }
    if (action === 'space-tap') {
      const step = stepDoubleSpace(lastSpaceTapMs, nowFn(), doubleSpaceMs);
      lastSpaceTapMs = step.nextLastMs;
      if (step.toggled) {
        toggleMode();
      }
    }
  };

  const onKeyUp = (ev: KeyboardEvent) => {
    if (disposed || syntheticEvents.has(ev)) return;
    // If the player started cruising while physically holding W and now lifts their finger,
    // keep the synthetic forward hold active instead of halting auto-walk.
    if (cruising && ev.code === 'KeyW') {
      ev.stopImmediatePropagation();
    }
  };

  const onCanvasDblClick = (ev: MouseEvent) => {
    if (disposed || hasOpenModal() || isCleanView()) return;
    const target = ev.target as HTMLElement | null;
    if (target?.tagName !== 'CANVAS') return;
    if (target.closest?.('.aw-ui')) return;
    togglePointerLock();
  };

  const onBlur = () => {
    lastSpaceTapMs = -1;
    setCruise(false);
  };

  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      lastSpaceTapMs = -1;
      setCruise(false);
    }
  };

  const onLockChange = () => {
    if (!disposed) syncUi();
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined' || typeof window === 'undefined') {
        return;
      }

      let existingStyle = document.getElementById(
        INTERACTION_V2_STYLE_ID,
      ) as HTMLStyleElement | null;
      if (!existingStyle) {
        existingStyle = document.createElement('style');
        existingStyle.id = INTERACTION_V2_STYLE_ID;
        existingStyle.textContent = INTERACTION_V2_CSS;
        (document.head ?? document.documentElement)?.append(existingStyle);
      }
      styleEl = existingStyle;
      styleDoc = document;
      iv2StyleRefCounts.set(document, (iv2StyleRefCounts.get(document) ?? 0) + 1);

      const ret = document.createElement('div');
      ret.className = 'aw-iv2-reticle';
      ret.dataset.flag = 'interaction-v2-reticle';
      ret.setAttribute('aria-hidden', 'true');
      document.body.append(ret);
      reticleEl = ret;

      const pill = document.createElement('div');
      pill.className = 'aw-iv2-pill';
      pill.dataset.flag = 'interaction-v2';
      pill.setAttribute('role', 'group');
      pill.setAttribute(
        'aria-label',
        'Interaction v2 controls: drag to look, double-Space fly, V cruise, L lock cursor',
      );
      pill.title = 'Drag to look · Double-Space fly · V cruise · L lock cursor';

      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.className = 'aw-iv2-btn';
      cBtn.dataset.action = 'cruise';
      cBtn.setAttribute('aria-pressed', 'false');
      cBtn.setAttribute('aria-keyshortcuts', 'v');
      cBtn.textContent = 'Cruise (V)';
      cBtn.addEventListener('click', () => {
        if (!disposed) setCruise(!cruising);
      });

      const lBtn = document.createElement('button');
      lBtn.type = 'button';
      lBtn.className = 'aw-iv2-btn';
      lBtn.dataset.action = 'lock';
      lBtn.setAttribute('aria-pressed', 'false');
      lBtn.setAttribute('aria-keyshortcuts', 'l');
      lBtn.textContent = 'Lock (L)';
      lBtn.addEventListener('click', () => {
        if (!disposed) togglePointerLock();
      });

      pill.append(cBtn, lBtn);
      pillEl = pill;
      cruiseBtn = cBtn;
      lockBtn = lBtn;

      const applyPlacement = (hosted: boolean) => {
        pill.style.cssText = hosted
          ? 'pointer-events:auto;flex:0 0 auto;align-self:flex-end'
          : 'position:fixed;right:16px;bottom:16px;z-index:var(--aw-z-hud-pill, 15);pointer-events:auto';
      };

      const mountInBottomRight = (): boolean => {
        const area =
          typeof document.querySelector === 'function'
            ? document.querySelector<HTMLElement>('.aw-area.aw-bottom-right')
            : null;
        if (!area) return false;
        applyPlacement(true);
        const privacy = area.querySelector('[data-panel="telemetry-notice"]');
        if (privacy) {
          area.insertBefore(pill, privacy);
        } else if (pill.parentElement !== area) {
          area.append(pill);
        }
        return true;
      };

      if (!mountInBottomRight()) {
        applyPlacement(false);
        document.body.append(pill);
      }

      if (typeof MutationObserver !== 'undefined') {
        shellObserver = new MutationObserver((records) => {
          if (disposed || pillEl !== pill) {
            shellObserver?.disconnect();
            shellObserver = null;
            return;
          }
          const relevant = records.some(
            (r) => r.target !== ret && r.target !== pill && !pill.contains(r.target),
          );
          if (!relevant) return;
          if (pill.parentElement === document.body) {
            mountInBottomRight();
          }
          if (cruising && (hasOpenModal() || isCleanView())) {
            setCruise(false);
          } else {
            syncUi();
          }
        });
        shellObserver.observe(document.documentElement ?? document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'open', 'hidden'],
        });
      }

      offRing = app.onRingChange?.((next) => {
        if (disposed) return;
        currentMode = next.mode;
        lastSpaceTapMs = -1;
        setCruise(false);
      });

      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('keyup', onKeyUp, true);
      window.addEventListener('blur', onBlur);
      document.addEventListener('dblclick', onCanvasDblClick);
      document.addEventListener('visibilitychange', onVisibility);
      document.addEventListener('pointerlockchange', onLockChange);
      syncUi();
    },
    () => {
      // Optional interaction flag; startup errors are handled by the shell.
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    setCruise(false);
    lastSpaceTapMs = -1;
    const stopRing = offRing;
    const obsRef = shellObserver;
    const retRef = reticleEl;
    const pillRef = pillEl;
    const styRef = styleEl;
    const styDocRef = styleDoc;
    offRing = undefined;
    shellObserver = null;
    reticleEl = null;
    pillEl = null;
    cruiseBtn = null;
    lockBtn = null;
    styleEl = null;
    styleDoc = null;
    for (const cleanup of [
      () => stopRing?.(),
      () => obsRef?.disconnect(),
      () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('keydown', onKeyDown, true);
          window.removeEventListener('keyup', onKeyUp, true);
          window.removeEventListener('blur', onBlur);
        }
      },
      () => {
        if (typeof document !== 'undefined') {
          document.removeEventListener('dblclick', onCanvasDblClick);
          document.removeEventListener('visibilitychange', onVisibility);
          document.removeEventListener('pointerlockchange', onLockChange);
        }
      },
      () => retRef?.remove(),
      () => pillRef?.remove(),
      () => {
        if (styDocRef) {
          const remaining = Math.max(0, (iv2StyleRefCounts.get(styDocRef) ?? 1) - 1);
          if (remaining === 0) {
            iv2StyleRefCounts.delete(styDocRef);
            styRef?.remove();
          } else {
            iv2StyleRefCounts.set(styDocRef, remaining);
          }
        }
      },
    ]) {
      try {
        cleanup();
      } catch {
        // Ensure full teardown even if one cleanup throws.
      }
    }
  };
}
