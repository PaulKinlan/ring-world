// Lazy-loaded `?flags=starwell-beams` streamer, accessible pill HUD, and
// collision-free `Alt+Shift+W` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createStarwellBeamsSender, type StarwellBeamsSender } from './render-bridge.ts';
import { computeStarwellBeamField } from './shafts.ts';

export const STARWELL_BEAMS_HOTKEY_CODE = 'KeyW';

export interface StarwellBeamsController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachStarwellBeamsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: StarwellBeamsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-starwell-beams-styles';
const INTERACTIVE_ISOLATION_CODES = new Set([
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

export const STARWELL_BEAMS_CSS = `
.aw-sw-hud {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(92, 212, 255, 0.48);
  background: rgba(9, 20, 30, 0.86);
  color: #e6f9ff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-first-light:not([hidden])),
  body:has(.aw-sd-host:not([hidden])),
  body:has(.aw-se-root:not([hidden]))
) .aw-sw-hud {
  top: 108px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-se-root:not([hidden])),
  body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-first-light:not([hidden])):has(.aw-se-root:not([hidden])),
  body:has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden]))
) .aw-sw-hud {
  top: 152px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-se-root:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden])),
  body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden]))
) .aw-sw-hud {
  top: 196px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden]))
) .aw-sw-hud {
  top: 240px;
}
.aw-sw-hud[data-mode="BIOVENT"] {
  border-color: rgba(68, 240, 212, 0.72);
}
.aw-sw-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-sw-btn:hover {
  background: rgba(255, 255, 255, 0.16);
  border-color: rgba(126, 228, 255, 0.65);
}
.aw-sw-btn:focus-visible {
  outline: 2px solid #7ee4ff;
  outline-offset: 2px;
}
.aw-sw-hud[hidden],
html.aw-clean .aw-sw-hud,
body:has(.aw-ui.aw-clean) .aw-sw-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sw-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sw-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sw-btn,
  .aw-sw-btn:hover,
  .aw-sw-btn:focus-visible {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sw-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STARWELL_BEAMS_CSS;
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

/** Guards `Alt+Shift+W` cleanly against `KeyW`/`Shift+W`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreStarwellKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== STARWELL_BEAMS_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Fall through cleanly if querySelector fails.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Fall through cleanly if querySelector fails.
    }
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

export function attachStarwellBeams(
  app: App,
  opts: AttachStarwellBeamsOptions = {},
): StarwellBeamsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: StarwellBeamsSender | null =
    opts.renderSender ?? (opts.renderPort ? createStarwellBeamsSender(opts.renderPort) : null);

  if (!doc || typeof doc.createElement !== 'function') {
    sender?.close();
    return {
      get visible() {
        return false;
      },
      setVisible() {},
      toggleVisible() {},
      refreshNow() {},
      stop() {},
    };
  }

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-sw-hud';
  host.dataset.panel = 'starwell-beams';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-sw-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Starwell Beams ON (Alt+Shift+W)';

  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, mode: string): void => {
    if (statusSpan.textContent !== text) {
      statusSpan.textContent = text;
    }
    if (host.dataset.mode !== mode) {
      host.dataset.mode = mode;
    }
    const nextPressed = visible ? 'true' : 'false';
    if (toggleBtn.getAttribute('aria-pressed') !== nextPressed) {
      toggleBtn.setAttribute('aria-pressed', nextPressed);
    }
    const nextLabel = visible
      ? 'Starwell Beams ON (Alt+Shift+W)'
      : 'Starwell Beams OFF (Alt+Shift+W)';
    if (toggleBtn.textContent !== nextLabel) {
      toggleBtn.textContent = nextLabel;
    }
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const sample = computeStarwellBeamField(activeSpec, pos, timeS, reducedMotion);

    sender?.send(activeKey, visible ? sample.beams : [], sample.skyLight, {
      active: visible,
      reducedMotion,
    });

    const labelText =
      sample.modeLabel === 'VACUUM'
        ? 'Starwell Beams: Vacuum'
        : visible
          ? `Starwell: ${sample.beams.length} shafts (${sample.modeLabel})`
          : 'Starwell Beams: Muted';
    renderHud(labelText, sample.modeLabel);
  };

  const syncReducedMotion = (): void => {
    reducedMotion = Boolean(mql?.matches);
    sender?.setReducedMotion(reducedMotion);
    refresh();
  };

  if (win && typeof win.matchMedia === 'function') {
    mql = win.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion = mql.matches;
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', syncReducedMotion);
    }
  }

  const onToggleClick = (): void => {
    visible = !visible;
    refresh();
  };
  toggleBtn.addEventListener('click', onToggleClick);

  const onHostKeyDown = (e: KeyboardEvent): void => {
    if (e.code === STARWELL_BEAMS_HOTKEY_CODE && e.altKey && e.shiftKey) return;
    if (INTERACTIVE_ISOLATION_CODES.has(e.code)) {
      e.stopPropagation();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreStarwellKeyEvent(e, doc)) return;
    e.preventDefault();
    visible = !visible;
    refresh();
  };
  win?.addEventListener('keydown', onKeyDown);

  const stopRaf = (): void => {
    if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const tick = (nowMs: number): void => {
    rafId = null;
    if (stopped || doc.visibilityState === 'hidden') return;
    if (nowMs - lastRefreshMs >= 320) {
      lastRefreshMs = nowMs;
      refresh();
    }
    scheduleRaf();
  };

  const scheduleRaf = (): void => {
    if (
      stopped ||
      rafId !== null ||
      doc.visibilityState === 'hidden' ||
      !win ||
      typeof win.requestAnimationFrame !== 'function'
    ) {
      return;
    }
    rafId = win.requestAnimationFrame(tick);
  };

  const onVisibilityChange = (): void => {
    if (doc.visibilityState === 'hidden') {
      stopRaf();
    } else {
      lastRefreshMs = -1000;
      refresh();
      scheduleRaf();
    }
  };
  doc.addEventListener('visibilitychange', onVisibilityChange);

  const bindSpec = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    try {
      activeKey = ringKey(spec);
    } catch (err) {
      obs.error(err, { kind: 'starwell-beams.ring-key' });
      activeKey = '';
      return;
    }
    lastRefreshMs = -1000;
    refresh();
    scheduleRaf();
  };

  if (app.spec) bindSpec(app.spec);
  if (typeof app.onRingChange === 'function') {
    unsubRing = app.onRingChange((next) => {
      if (next?.spec) bindSpec(next.spec);
    });
  }

  return {
    get visible() {
      return visible;
    },
    setVisible(next) {
      visible = Boolean(next);
      refresh();
    },
    toggleVisible() {
      visible = !visible;
      refresh();
    },
    refreshNow() {
      refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopRaf();
      unsubRing?.();
      unsubRing = undefined;
      win?.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('keydown', onHostKeyDown);
      toggleBtn.removeEventListener('click', onToggleClick);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      if (mql && typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', syncReducedMotion);
      }
      sender?.clear(activeKey || undefined);
      sender?.close();
      host.remove();
      doc.getElementById(STYLE_ID)?.remove();
    },
  };
}

export default attachStarwellBeams;
