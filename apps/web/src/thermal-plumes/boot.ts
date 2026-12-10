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
const styleRefCounts = new WeakMap<Document, number>();

export const THERMAL_PLUMES_HUD_CSS = `
.aw-tp-hud {
  box-sizing: border-box;
  position: fixed;
  top: 168px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 24px);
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
  box-sizing: border-box;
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
body:has(.aw-ui.aw-clean) .aw-tp-hud,
html[data-aw-clean] .aw-tp-hud,
body:has(.aw-clean, [data-aw-clean], .aw-photo-mode, [data-aw-photo-mode], .aw-hud-hidden) .aw-tp-hud,
.aw-clean .aw-tp-hud {
  display: none;
}
@media (max-width: 600px) {
  .aw-tp-hud {
    max-width: calc(100dvw - 16px);
    padding: 4px 10px;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .aw-tp-btn {
    min-height: 36px;
    padding: 6px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-tp-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-tp-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-tp-btn {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-tp-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyles(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = THERMAL_PLUMES_HUD_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleRefCounts.delete(doc);
    try {
      doc.getElementById(STYLE_ID)?.remove();
    } catch {
      // Ignore detached style errors.
    }
  } else {
    styleRefCounts.set(doc, next);
  }
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function isCleanViewActive(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore stub errors.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    return (
      doc.querySelector(
        '.aw-clean, [data-aw-clean], .aw-photo-mode, [data-aw-photo-mode], .aw-hud-hidden',
      ) != null
    );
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
  if (Array.isArray(path)) {
    for (let i = 0; i < path.length; i++) {
      if (isEditableKeyTarget(path[i] as EventTarget | null | undefined)) return true;
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachThermalPlumes(
  app: App,
  opts: AttachThermalPlumesOptions | null | undefined = {},
): ThermalPlumesController {
  const safeOpts: AttachThermalPlumesOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: ThermalPlumesSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createThermalPlumesSender(safeOpts.renderPort) : null);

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

  acquireStyles(doc);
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
    let view: ReturnType<NonNullable<App['readCurrentView']>> | undefined;
    try {
      view = app?.readCurrentView?.();
    } catch {
      view = undefined;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const sample = sampleNearbyThermalPlumes(
      activeSpec,
      cachedCtx,
      pos,
      undefined,
      safeOpts.featuresOverride,
    );
    try {
      sender?.send(activeKey, visible ? sample.plumes : [], {
        active: visible,
        reducedMotion,
      });
    } catch {
      // Isolate render-sender failures.
    }

    if (sample.insideId !== lastInsideId) {
      lastInsideId = sample.insideId;
      if (sample.insideId) {
        try {
          obs.event('render.thermal_plumes.inside', {
            id: sample.insideId,
            liftMps: sample.insideLiftMps,
          });
        } catch {
          // Isolate telemetry failures.
        }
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
    const key = safeRingKey(spec);
    if (!key) return;
    activeSpec = spec;
    activeKey = key;
    if (safeOpts.featuresOverride !== undefined) {
      cachedCtx = null;
    } else {
      try {
        cachedCtx = sharedMainRingContext(spec);
      } catch {
        cachedCtx = null;
      }
    }
    lastInsideId = null;
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.thermal_plumes.toggle', { visible });
    } catch {
      // Isolate telemetry failures.
    }
    refresh();
  };

  const toggleVisible = (): void => {
    if (stopped) return;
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
  try {
    win?.addEventListener?.('keydown', onKeyDown);
  } catch {
    // Ignore stubbed window errors.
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
      // Isolate render-sender failures.
    }
  };
  try {
    mql?.addEventListener?.('change', onReducedMotionChange);
  } catch {
    // Ignore stubbed MediaQueryList errors.
  }

  const isDocHidden = (): boolean => {
    try {
      return doc.visibilityState === 'hidden';
    } catch {
      return false;
    }
  };

  const cancelRaf = (): void => {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore teardown errors.
      }
      rafId = null;
    }
  };

  const scheduleRaf = (): void => {
    if (stopped || rafId !== null || isDocHidden()) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(tick);
      } catch {
        rafId = null;
      }
    }
  };

  const tick = (frameMs: number): void => {
    rafId = null;
    if (stopped || isDocHidden()) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && nowMs - lastRefreshMs >= 500) {
      lastRefreshMs = nowMs;
      refresh();
    }
    scheduleRaf();
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelRaf();
    } else {
      lastRefreshMs = -1000;
      refresh();
      scheduleRaf();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Ignore stubbed document errors.
  }

  if (app?.spec) {
    onRing(app.spec);
  } else {
    renderHud('Scanning thermal plumes...', false);
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) onRing(next.spec);
    });
  } catch {
    unsubRing = undefined;
  }

  scheduleRaf();

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    refreshNow() {
      if (stopped) return;
      refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelRaf();
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener?.('keydown', onKeyDown);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        host.removeEventListener('keydown', onHostKeyDown);
      } catch {
        // Ignore teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onReducedMotionChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        toggleBtn.removeEventListener('click', toggleVisible);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore teardown errors.
      }
      try {
        host.remove();
      } catch {
        // Ignore detached DOM errors.
      }
      releaseStyles(doc);
      cachedCtx = null;
    },
  };
}
