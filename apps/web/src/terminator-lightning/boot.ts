// Lazy-loaded `?flags=rim-lightning` Terminator storm-front streamer, accessible pill HUD,
// and collision-free `Alt+Shift+E` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createRimLightningSender, type RimLightningSender } from './render-bridge.ts';
import { buildTerminatorStormSample } from './storm.ts';

export const RIM_LIGHTNING_HOTKEY_CODE = 'KeyE';

export interface RimLightningController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachRimLightningOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimLightningSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-rim-lightning-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-tl-hud {
  position: fixed;
  top: 384px;
  left: 50%;
  right: auto;
  bottom: auto;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(190, 148, 255, 0.44);
  background: rgba(14, 12, 26, 0.84);
  color: #f4eaff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-tl-hud[hidden] {
  display: none;
}
.aw-tl-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-tl-btn:focus-visible {
  outline: 2px solid #be94ff;
  outline-offset: 2px;
}
html.aw-clean .aw-tl-hud,
.aw-clean .aw-tl-hud,
body:has(.aw-ui.aw-clean) .aw-tl-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-tl-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-tl-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-tl-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-tl-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function isCleanViewActive(doc: Document): boolean {
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null;
  } catch {
    return false;
  }
}

/** Guards `Alt+Shift+E` cleanly against `KeyE`/`Shift+E`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreRimLightningKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== RIM_LIGHTNING_HOTKEY_CODE) return true;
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
  let path: EventTarget[] | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      path = e.composedPath();
    } catch {
      path = undefined;
    }
  }
  const target = Array.isArray(path) && path.length > 0 ? path[0] : e.target;
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
  if (isEditableKeyTarget(doc.activeElement)) return true;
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

export function attachRimLightning(
  app: App,
  opts: AttachRimLightningOptions = {},
): RimLightningController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: RimLightningSender | null =
    opts.renderSender ?? (opts.renderPort ? createRimLightningSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastRefreshMs = -1000;
  let animTimeS = 0;
  let rafId: number | null = null;
  let mql: MediaQueryList | null = null;
  let unsubRing: (() => void) | undefined;

  ensureStyles(doc);

  const host = doc.createElement('div');
  host.className = 'aw-tl-hud';
  host.dataset.panel = 'terminator-lightning';

  const statusText = doc.createElement('span');
  statusText.setAttribute('role', 'status');
  statusText.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-tl-btn';
  toggleBtn.textContent = 'Storm Arcs · Alt+Shift+E';

  host.append(statusText, toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (label: string): void => {
    statusText.textContent = label;
    toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      visible
        ? 'Hide Terminator storm arcs and sprite halos (Alt+Shift+E)'
        : 'Show Terminator storm arcs and sprite halos (Alt+Shift+E)',
    );
  };

  const refresh = (nowMs = 0): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const viewTime =
      view && typeof (view as { timeS?: unknown }).timeS === 'number'
        ? ((view as { timeS: number }).timeS ?? animTimeS)
        : animTimeS;
    const sample = buildTerminatorStormSample(activeSpec, pos, viewTime, reducedMotion);

    sender?.send(activeKey, visible ? sample.cells : [], {
      stormActivity: sample.stormActivity,
      active: visible,
      reducedMotion,
    });
    lastRefreshMs = Number.isFinite(nowMs) ? nowMs : lastRefreshMs;

    if (!visible) {
      renderHud('Storm Arcs hidden');
    } else if (sample.activeCount <= 0) {
      renderHud('Storm Arcs · clear sky');
    } else {
      renderHud(
        reducedMotion
          ? `Storm Glow · ${sample.activeCount} cells (calm)`
          : `Storm Arcs · ${sample.activeCount} cells`,
      );
    }
  };

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    activeKey = ringKey(spec);
    lastRefreshMs = -1000;
    refresh(0);
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    obs.event('render.rim_lightning.toggle', { visible });
    refresh(lastRefreshMs);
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
    if (!shouldIgnoreRimLightningKeyEvent(e, doc)) {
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
    if (stopped || shouldIgnoreRimLightningKeyEvent(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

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
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
    refresh(lastRefreshMs);
  };
  mql?.addEventListener?.('change', onReducedMotionChange);

  const tick = (frameMs: number): void => {
    if (stopped) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (!reducedMotion) {
      animTimeS = nowMs * 0.001;
    }
    if (activeSpec && nowMs - lastRefreshMs >= 220) {
      refresh(nowMs);
    }
    if (!stopped && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  if (app.spec) {
    onRing(app.spec);
  } else {
    renderHud('Storm Arcs ready...');
  }

  unsubRing = app.onRingChange?.((next) => {
    if (!stopped && next?.spec) onRing(next.spec);
  });

  if (typeof win?.requestAnimationFrame === 'function') {
    rafId = win.requestAnimationFrame(tick);
  }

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
      if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
        try {
          win.cancelAnimationFrame(rafId);
        } catch {
          // Ignore teardown errors.
        }
        rafId = null;
      }
      unsubRing?.();
      win?.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('keydown', onHostKeyDown);
      mql?.removeEventListener?.('change', onReducedMotionChange);
      toggleBtn.removeEventListener('click', toggleVisible);
      sender?.clear(activeKey || undefined);
      sender?.close();
      try {
        host.remove();
      } catch {
        // Ignore detached DOM errors.
      }
      try {
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-tl-hud')) {
          doc.getElementById(STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
    },
  };
}
