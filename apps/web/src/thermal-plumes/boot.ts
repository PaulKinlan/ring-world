// Lazy-loaded `?flags=thermal-plumes` live updraft streamer, accessible pill HUD, and
// collision-free `Shift+S` visibility toggle (#5106 accessible, 0 innerHTML).
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createThermalPlumesSender, type ThermalPlumesSender } from './render-bridge.ts';
import { sampleNearbyThermalPlumes } from './sampler.ts';

export const THERMAL_PLUMES_HOTKEY_CODE = 'KeyS';

export interface ThermalPlumesController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachThermalPlumesOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ThermalPlumesSender | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly featuresOverride?: readonly Feature[] | null;
}

const STYLE_ID = 'aw-thermal-plumes-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-tp-hud {
  position: fixed;
  top: 168px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 198, 92, 0.38);
  background: rgba(14, 16, 22, 0.84);
  color: #fff6e2;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-tp-hud[data-inside="true"] {
  border-color: rgba(114, 246, 210, 0.78);
}
.aw-tp-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-tp-btn:focus-visible {
  outline: 2px solid #ffc65c;
  outline-offset: 2px;
}
html.aw-clean .aw-tp-hud,
body:has(.aw-ui.aw-clean) .aw-tp-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-tp-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-tp-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-tp-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-tp-btn:focus-visible {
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

export function shouldIgnoreThermalPlumesKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== THERMAL_PLUMES_HOTKEY_CODE) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (isCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (hasOpenModalDialog(doc)) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore partial stub querySelector errors and fall through to editable target checks.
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

export function attachThermalPlumes(
  app: App,
  opts: AttachThermalPlumesOptions = {},
): ThermalPlumesController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: ThermalPlumesSender | null =
    opts.renderSender ?? (opts.renderPort ? createThermalPlumesSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let cachedCtx: RingContext | null = null;
  let lastInsideId: string | null = null;
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-tp-hud';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');
  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-tp-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Plumes ON (Shift+S)';
  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, inside: boolean): void => {
    statusSpan.textContent = text;
    host.dataset.inside = inside ? 'true' : 'false';
    toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggleBtn.textContent = visible ? 'Plumes ON (Shift+S)' : 'Plumes OFF (Shift+S)';
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const sample = sampleNearbyThermalPlumes(
      activeSpec,
      cachedCtx,
      pos,
      undefined,
      opts.featuresOverride,
    );
    sender?.send(activeKey, visible ? sample.plumes : [], {
      active: visible,
      reducedMotion,
    });

    if (sample.insideId !== lastInsideId) {
      lastInsideId = sample.insideId;
      if (sample.insideId) {
        obs.event('render.thermal_plumes.inside', {
          id: sample.insideId,
          liftMps: sample.insideLiftMps,
        });
      }
    }

    if (!visible) {
      renderHud('Thermal plumes hidden', false);
    } else if (sample.insideId && sample.insideLiftMps > 0) {
      renderHud(`Updraft +${sample.insideLiftMps} m/s`, true);
    } else if (sample.plumes.length > 0 && sample.nearestDistM !== null) {
      renderHud(
        `${sample.plumes.length} plumes · nearest ${sample.nearestDistM}m (+${sample.nearestLiftMps} m/s)`,
        false,
      );
    } else {
      renderHud('Calm air · no nearby plumes', false);
    }
  };

  const onRing = (spec: RingSpec): void => {
    activeSpec = spec;
    activeKey = ringKey(spec);
    cachedCtx = opts.featuresOverride !== undefined ? null : sharedMainRingContext(spec);
    lastInsideId = null;
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    obs.event('render.thermal_plumes.toggle', { visible });
    refresh();
  };

  const toggleVisible = (): void => {
    setVisible(!visible);
  };

  const onHostKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    const isPassThrough =
      e.code === 'Escape' ||
      (e.code === 'KeyH' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) ||
      (e.code === THERMAL_PLUMES_HOTKEY_CODE &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey);
    if (
      !isPassThrough &&
      (typeof host.contains !== 'function' || host.contains(e.target as Node | null))
    ) {
      e.stopPropagation();
    }
    if (!shouldIgnoreThermalPlumesKeyEvent(e, doc)) {
      e.preventDefault();
      toggleVisible();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);
  toggleBtn.addEventListener('click', toggleVisible);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreThermalPlumesKeyEvent(e, doc)) return;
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
    renderHud('Scanning thermal plumes...', false);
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
      refresh();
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
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-tp-hud')) {
          doc.getElementById(STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
      cachedCtx = null;
    },
  };
}
