// Lazy-loaded `?flags=rim-aurora` geomagnetic/eclipse streamer, accessible pill HUD, and
// collision-free `Alt+Shift+A` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { computeRimAuroraActivity } from './activity.ts';
import { createRimAuroraSender, type RimAuroraSender } from './render-bridge.ts';

export const RIM_AURORA_HOTKEY_CODE = 'KeyA';

export interface RimAuroraController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachRimAuroraOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimAuroraSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-rim-aurora-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-ra-hud {
  position: fixed;
  top: 204px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(94, 248, 200, 0.36);
  background: rgba(11, 14, 24, 0.84);
  color: #e6fff8;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-ra-hud[data-phase="ECLIPSE"] {
  border-color: rgba(232, 114, 255, 0.74);
}
.aw-ra-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-ra-btn:focus-visible {
  outline: 2px solid #5ef8c8;
  outline-offset: 2px;
}
html.aw-clean .aw-ra-hud,
body:has(.aw-ui.aw-clean) .aw-ra-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ra-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ra-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ra-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ra-btn:focus-visible {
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

/** Guards `Alt+Shift+A` cleanly against plain `KeyA`/`Shift+A`/`Ctrl+Alt+A`, Clean View, modals, IME, and inputs. */
export function shouldIgnoreRimAuroraKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== RIM_AURORA_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Fall through to editable target checks if querySelector fails.
    }
  }
  const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
  const target = Array.isArray(path) && path.length > 0 ? path[0] : e.target;
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachRimAurora(app: App, opts: AttachRimAuroraOptions = {}): RimAuroraController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: RimAuroraSender | null =
    opts.renderSender ?? (opts.renderPort ? createRimAuroraSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastPhase = 'QUIET';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-ra-hud';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-ra-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Aurora ON (Alt+Shift+A)';

  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, phase: string): void => {
    statusSpan.textContent = text;
    host.dataset.phase = phase;
    toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggleBtn.textContent = visible ? 'Aurora ON (Alt+Shift+A)' : 'Aurora OFF (Alt+Shift+A)';
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const result = computeRimAuroraActivity(activeSpec, pos, timeS);

    sender?.send(activeKey, visible ? result.curtains : [], result.activity, {
      active: visible,
      reducedMotion,
    });

    if (result.phaseLabel !== lastPhase) {
      lastPhase = result.phaseLabel;
      obs.event('render.rim_aurora.phase', {
        phase: result.phaseLabel,
        stormPercent: result.stormPercent,
      });
    }

    if (!visible) {
      renderHud('Rim aurora hidden', 'QUIET');
    } else if (result.curtains.length > 0) {
      renderHud(`Aurora · ${result.phaseLabel} · ${result.stormPercent}%`, result.phaseLabel);
    } else {
      renderHud('Aurora · QUIET (midday)', 'QUIET');
    }
  };

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    activeKey = ringKey(spec);
    lastPhase = 'QUIET';
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    obs.event('render.rim_aurora.toggle', { visible });
    refresh();
  };

  const toggleVisible = (): void => {
    if (stopped) return;
    setVisible(!visible);
  };

  const onHostKeyDown = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (!stopped && !shouldIgnoreRimAuroraKeyEvent(e, doc)) {
      e.preventDefault();
      toggleVisible();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);
  toggleBtn.addEventListener('click', toggleVisible);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreRimAuroraKeyEvent(e, doc)) return;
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
  };
  mql?.addEventListener?.('change', onReducedMotionChange);

  const tick = (frameMs: number): void => {
    if (stopped) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && nowMs - lastRefreshMs >= 500) {
      lastRefreshMs = nowMs;
      refresh();
    }
    if (!stopped && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  if (app.spec) {
    onRing(app.spec);
  } else {
    renderHud('Monitoring rim aurora...', 'QUIET');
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
      if (!stopped) refresh();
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
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-ra-hud')) {
          doc.getElementById(STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
    },
  };
}
