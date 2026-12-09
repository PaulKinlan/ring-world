// Lazy-loaded `?flags=meteor-shower` dusk/umbra radiant meteor streamer, accessible pill HUD,
// and collision-free `Alt+Shift+M` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { buildMeteorRadiantSample } from './radiant.ts';
import { createMeteorShowerSender, type MeteorShowerSender } from './render-bridge.ts';

export const METEOR_SHOWER_HOTKEY_CODE = 'KeyM';

export interface MeteorShowerController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachMeteorShowerOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: MeteorShowerSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-meteor-shower-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-ms-hud {
  position: fixed;
  top: 348px;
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
  border: 1px solid rgba(132, 240, 198, 0.42);
  background: rgba(10, 16, 26, 0.84);
  color: #e8fff5;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-ms-hud[hidden] {
  display: none;
}
.aw-ms-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-ms-btn:focus-visible {
  outline: 2px solid #84f0c6;
  outline-offset: 2px;
}
html.aw-clean .aw-ms-hud,
.aw-clean .aw-ms-hud,
body:has(.aw-ui.aw-clean) .aw-ms-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ms-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ms-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ms-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ms-btn:focus-visible {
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

/** Guards `Alt+Shift+M` cleanly against `KeyM`/`Shift+M`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreMeteorShowerKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== METEOR_SHOWER_HOTKEY_CODE) return true;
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

export function attachMeteorShower(
  app: App,
  opts: AttachMeteorShowerOptions = {},
): MeteorShowerController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: MeteorShowerSender | null =
    opts.renderSender ?? (opts.renderPort ? createMeteorShowerSender(opts.renderPort) : null);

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
  host.className = 'aw-ms-hud';
  host.dataset.panel = 'meteor-shower';

  const statusText = doc.createElement('span');
  statusText.setAttribute('role', 'status');
  statusText.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-ms-btn';
  toggleBtn.textContent = 'Meteors · Alt+Shift+M';

  host.append(statusText, toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (label: string): void => {
    statusText.textContent = label;
    toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      visible
        ? 'Hide dusk and umbra meteor shower streaks (Alt+Shift+M)'
        : 'Show dusk and umbra meteor shower streaks (Alt+Shift+M)',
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
    const sample = buildMeteorRadiantSample(activeSpec, pos, viewTime, reducedMotion);

    sender?.send(activeKey, visible ? sample.streaks : [], {
      daylight: sample.daylight,
      active: visible,
      reducedMotion,
    });
    lastRefreshMs = Number.isFinite(nowMs) ? nowMs : lastRefreshMs;

    if (!visible) {
      renderHud('Meteors hidden');
    } else if (sample.activeCount <= 0) {
      renderHud('Meteors · bright noon standby');
    } else {
      renderHud(`Meteors · ${sample.activeCount} streaks`);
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
    obs.event('render.meteor_shower.toggle', { visible });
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
    if (!shouldIgnoreMeteorShowerKeyEvent(e, doc)) {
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
    if (stopped || shouldIgnoreMeteorShowerKeyEvent(e, doc)) return;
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
    if (activeSpec && nowMs - lastRefreshMs >= 200) {
      refresh(nowMs);
    }
    if (!stopped && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  if (app.spec) {
    onRing(app.spec);
  } else {
    renderHud('Meteors ready...');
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
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-ms-hud')) {
          doc.getElementById(STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
    },
  };
}
