// Lazy-loaded `?flags=arch-sunbeams` crepuscular shaft streamer, accessible pill HUD, and
// collision-free `Alt+Shift+B` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { computeArchSunbeamShafts } from './rays.ts';
import { type ArchSunbeamsSender, createArchSunbeamsSender } from './render-bridge.ts';

export const ARCH_SUNBEAMS_HOTKEY_CODE = 'KeyB';

export interface ArchSunbeamsController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachArchSunbeamsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ArchSunbeamsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-arch-sunbeams-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-sb-hud {
  position: fixed;
  top: 240px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 206, 108, 0.42);
  background: rgba(20, 16, 11, 0.84);
  color: #fff8e6;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-sb-hud[data-phase="TERMINATOR"] {
  border-color: rgba(255, 168, 72, 0.78);
}
.aw-sb-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-sb-btn:focus-visible {
  outline: 2px solid #ffd26c;
  outline-offset: 2px;
}
html.aw-clean .aw-sb-hud,
body:has(.aw-ui.aw-clean) .aw-sb-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sb-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sb-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sb-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sb-btn:focus-visible {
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

/** Guards `Alt+Shift+B` cleanly against `KeyB`/`Shift+B`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreArchSunbeamsKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== ARCH_SUNBEAMS_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Fall through to editable target checks if querySelector fails.
  }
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

export function attachArchSunbeams(
  app: App,
  opts: AttachArchSunbeamsOptions = {},
): ArchSunbeamsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: ArchSunbeamsSender | null =
    opts.renderSender ?? (opts.renderPort ? createArchSunbeamsSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastPhase = 'ZENITH';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-sb-hud';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-sb-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Sunbeams ON (Alt+Shift+B)';

  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, phase: string): void => {
    if (statusSpan.textContent !== text) {
      statusSpan.textContent = text;
    }
    if (host.dataset.phase !== phase) {
      host.dataset.phase = phase;
    }
    const nextPressed = visible ? 'true' : 'false';
    if (toggleBtn.getAttribute('aria-pressed') !== nextPressed) {
      toggleBtn.setAttribute('aria-pressed', nextPressed);
    }
    const nextLabel = visible ? 'Sunbeams ON (Alt+Shift+B)' : 'Sunbeams OFF (Alt+Shift+B)';
    if (toggleBtn.textContent !== nextLabel) {
      toggleBtn.textContent = nextLabel;
    }
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const result = computeArchSunbeamShafts(activeSpec, pos, timeS);

    sender?.send(activeKey, visible ? result.shafts : [], result.lighting, {
      active: visible,
      reducedMotion,
    });

    if (result.phaseLabel !== lastPhase) {
      lastPhase = result.phaseLabel;
      obs.event('render.arch_sunbeams.phase', {
        phase: result.phaseLabel,
        rayCount: result.rayCount,
      });
    }

    if (!visible) {
      renderHud('Arch sunbeams hidden', 'ZENITH');
    } else if (result.rayCount > 0) {
      renderHud(`Sunbeams · ${result.phaseLabel} · ${result.rayCount} shafts`, result.phaseLabel);
    } else {
      renderHud('Sunbeams · FULL ECLIPSE', 'FULL-ECLIPSE');
    }
  };

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    activeKey = ringKey(spec);
    lastPhase = 'ZENITH';
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    obs.event('render.arch_sunbeams.toggle', { visible });
    refresh();
  };

  const toggleVisible = (): void => {
    if (stopped) return;
    setVisible(!visible);
  };

  const onHostKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.code === 'Escape') return;
    if (e.code === 'KeyH' && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) return;
    if (
      e.target != null &&
      typeof host.contains === 'function' &&
      !host.contains(e.target as Node)
    ) {
      return;
    }
    if (!shouldIgnoreArchSunbeamsKeyEvent(e, doc)) {
      e.stopPropagation();
      e.preventDefault();
      toggleVisible();
      return;
    }
    if (
      e.code === 'Space' ||
      e.code === 'Enter' ||
      e.code === 'KeyW' ||
      e.code === 'KeyA' ||
      e.code === 'KeyS' ||
      e.code === 'KeyD' ||
      e.code.startsWith('Arrow')
    ) {
      e.stopPropagation();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);
  toggleBtn.addEventListener('click', toggleVisible);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreArchSunbeamsKeyEvent(e, doc)) return;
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
    renderHud('Calibrating arch sunbeams...', 'ZENITH');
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
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-sb-hud')) {
          doc.getElementById(STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
    },
  };
}
