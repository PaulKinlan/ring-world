// Lazy-loaded `?flags=sky-trails` sky traffic streamer, accessible pill HUD, and
// collision-free `Alt+Shift+L` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createSkyTrailsSender, type SkyTrailsSender } from './render-bridge.ts';
import { buildSkyTrailsSample } from './traffic.ts';

export const SKY_TRAILS_HOTKEY_CODE = 'KeyL';

export interface SkyTrailsController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachSkyTrailsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SkyTrailsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-sky-trails-styles';
const styleRefCounts = new WeakMap<Document, number>();

export const SKY_TRAILS_CSS = `
.aw-st-hud {
  position: fixed;
  top: auto;
  left: 50%;
  right: auto;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 20px);
  box-sizing: border-box;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(130, 198, 255, 0.42);
  background: rgba(10, 16, 26, 0.84);
  color: #e8f4ff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-st-hud[hidden] {
  display: none;
}
.aw-st-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-st-btn:focus-visible {
  outline: 2px solid #82c6ff;
  outline-offset: 2px;
}
html.aw-clean .aw-st-hud,
body.aw-clean .aw-st-hud,
.aw-clean .aw-st-hud,
.aw-ui.aw-clean .aw-st-hud,
body:has(.aw-ui.aw-clean) .aw-st-hud {
  display: none;
}
@media (max-width: 680px) {
  .aw-st-hud {
    max-width: calc(100dvw - 16px);
    padding: 4px 10px;
  }
  .aw-st-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-st-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-st-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-st-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-st-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyles(doc: Document): () => void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = SKY_TRAILS_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  styleRefCounts.set(doc, (styleRefCounts.get(doc) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
    if (remaining === 0) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore detached style errors.
      }
    } else {
      styleRefCounts.set(doc, remaining);
    }
  };
}

function isCleanViewActive(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard body mocks.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

/** Guards `Alt+Shift+L` cleanly against `KeyL`/`Shift+L`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreSkyTrailsKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== SKY_TRAILS_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;
  try {
    if (hasOpenModalDialog(doc)) return true;
    if (
      typeof doc.querySelector === 'function' &&
      doc.querySelector('[aria-modal="true"]:not([hidden])') != null
    ) {
      return true;
    }
  } catch {
    // Fall through to editable target checks if querySelector fails.
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore throwing composedPath on synthetic mocks.
    }
  }
  return false;
}

const HOST_ISOLATED_KEYS = new Set([
  'Space',
  'Enter',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export function attachSkyTrails(app: App, opts: AttachSkyTrailsOptions = {}): SkyTrailsController {
  const safeOpts: AttachSkyTrailsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: SkyTrailsSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createSkyTrailsSender(safeOpts.renderPort) : null);

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      get visible() {
        return false;
      },
      setVisible() {},
      toggleVisible() {},
      refreshNow() {},
      stop() {
        try {
          sender?.close();
        } catch {
          // Isolate teardown failures.
        }
      },
    };
  }

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastRefreshMs = -1000;
  let simTimeS = 0;
  let rafId: number | null = null;
  let mql: MediaQueryList | null = null;
  let unsubRing: (() => void) | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const releaseStyles = acquireStyles(doc);

  const host = doc.createElement('div');
  host.className = 'aw-st-hud';
  host.dataset.panel = 'sky-trails';

  const statusText = doc.createElement('span');
  statusText.setAttribute('role', 'status');
  statusText.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-st-btn';
  toggleBtn.textContent = 'Sky Trails · Alt+Shift+L';

  host.append(statusText, toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (label: string): void => {
    statusText.textContent = label;
    toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      visible
        ? 'Hide orbital cargo contrails and glider arcs (Alt+Shift+L)'
        : 'Show orbital cargo contrails and glider arcs (Alt+Shift+L)',
    );
  };

  const refresh = (nowMs = 0): void => {
    if (stopped || !activeSpec || !activeKey) return;
    let view: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    try {
      view = app?.readCurrentView?.();
    } catch {
      view = undefined;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const sample = buildSkyTrailsSample(activeSpec, pos, simTimeS, reducedMotion);

    try {
      sender?.send(activeKey, visible ? sample.trails : [], {
        active: visible,
        reducedMotion,
      });
    } catch {
      // Isolate sender failures.
    }
    lastRefreshMs = Number.isFinite(nowMs) ? nowMs : lastRefreshMs;

    if (!visible) {
      renderHud('Sky Trails hidden');
    } else {
      renderHud(`Sky Trails · ${sample.cargoCount} Cargo · ${sample.gliderCount} Gliders`);
    }
  };

  const cancelLoop = (): void => {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore teardown errors.
      }
      rafId = null;
    }
  };

  const tick = (frameMs: number): void => {
    rafId = null;
    if (stopped || !visible || isDocHidden()) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (!reducedMotion) {
      simTimeS = nowMs * 0.001;
    }
    if (activeSpec && nowMs - lastRefreshMs >= 180) {
      refresh(nowMs);
    }
    if (!stopped && visible && !isDocHidden() && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const scheduleLoop = (): void => {
    if (stopped || !visible || isDocHidden() || rafId !== null) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden() || !visible) {
      cancelLoop();
    } else {
      scheduleLoop();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    try {
      activeKey = ringKey(spec);
    } catch {
      activeKey = '';
    }
    lastRefreshMs = -1000;
    refresh(0);
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.sky_trails.toggle', { visible });
    } catch {
      // Isolate telemetry failures.
    }
    refresh(lastRefreshMs);
    if (visible) {
      scheduleLoop();
    } else {
      cancelLoop();
    }
  };

  const toggleVisible = (): void => {
    if (stopped) return;
    setVisible(!visible);
  };

  const onHostKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.target && typeof host.contains === 'function' && !host.contains(e.target as Node)) {
      return;
    }
    if (!shouldIgnoreSkyTrailsKeyEvent(e, doc)) {
      e.stopPropagation();
      e.preventDefault();
      toggleVisible();
      return;
    }
    if (HOST_ISOLATED_KEYS.has(e.code) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.stopPropagation();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);
  toggleBtn.addEventListener('click', toggleVisible);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreSkyTrailsKeyEvent(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  try {
    win?.addEventListener?.('keydown', onKeyDown);
  } catch {
    // Isolate window listener errors.
  }

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }
  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender failures.
    }
    refresh(lastRefreshMs);
  };
  try {
    mql?.addEventListener?.('change', onReducedMotionChange);
  } catch {
    // Isolate listener failures.
  }

  if (app?.spec) {
    onRing(app.spec);
  } else {
    renderHud('Sky Trails ready...');
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) onRing(next.spec);
    });
  } catch {
    unsubRing = undefined;
  }

  scheduleLoop();

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    refreshNow() {
      if (!stopped) refresh(lastRefreshMs);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => unsubRing?.(),
        () => doc.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => win?.removeEventListener?.('keydown', onKeyDown),
        () => host.removeEventListener('keydown', onHostKeyDown),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
        () => toggleBtn.removeEventListener('click', toggleVisible),
        () => sender?.clear(activeKey || undefined),
        () => sender?.close(),
        () => host.remove(),
        () => releaseStyles(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubRing = undefined;
    },
  };
}
