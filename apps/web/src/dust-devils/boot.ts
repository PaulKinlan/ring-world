// Lazy-loaded `?flags=dust-devils` vortex field streamer, accessible pill HUD, and
// collision-free `Alt+Shift+N` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createDustDevilsSender, type DustDevilsSender } from './render-bridge.ts';
import { computeDustDevilField } from './vortex.ts';

export const DUST_DEVILS_HOTKEY_CODE = 'KeyN';
export const DUST_DEVILS_STYLE_ID = 'aw-dust-devils-styles';

export interface DustDevilsController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachDustDevilsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: DustDevilsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

function ensureStyles(doc: Document): void {
  if (doc.getElementById(DUST_DEVILS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = DUST_DEVILS_STYLE_ID;
  style.textContent = `
.aw-dd-hud {
  position: fixed;
  top: 278px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(24, 15, 9, 0.85);
  color: #fff3e0;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-dd-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-dd-btn:focus-visible {
  outline: 2px solid #fbbf24;
  outline-offset: 2px;
}
html.aw-clean .aw-dd-hud,
body:has(.aw-ui.aw-clean) .aw-dd-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-dd-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-dd-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-dd-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-dd-btn:focus-visible {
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

/** Guards `Alt+Shift+N` cleanly against plain `KeyN`/`Shift+N`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreDustDevilsKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== DUST_DEVILS_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;

  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Fall through to editable-target checks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Fall through cleanly.
    }
  }

  let target: EventTarget | null = null;
  try {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
    target = Array.isArray(path) && path.length > 0 ? (path[0] ?? null) : e.target;
  } catch {
    target = e.target;
  }
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachDustDevils(
  app: App,
  opts: AttachDustDevilsOptions = {},
): DustDevilsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: DustDevilsSender | null =
    opts.renderSender ?? (opts.renderPort ? createDustDevilsSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastStatus = '';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-dd-hud';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-dd-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Dust Devils ON (Alt+Shift+N)';

  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, status: string): void => {
    if (statusSpan.textContent !== text) {
      statusSpan.textContent = text;
    }
    if (host.dataset.status !== status) {
      host.dataset.status = status;
    }
    const nextPressed = visible ? 'true' : 'false';
    if (toggleBtn.getAttribute('aria-pressed') !== nextPressed) {
      toggleBtn.setAttribute('aria-pressed', nextPressed);
    }
    const nextLabel = visible ? 'Dust Devils ON (Alt+Shift+N)' : 'Dust Devils OFF (Alt+Shift+N)';
    if (toggleBtn.textContent !== nextLabel) {
      toggleBtn.textContent = nextLabel;
    }
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 40 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const result = computeDustDevilField(activeSpec, pos, timeS, reducedMotion);

    sender?.send(activeKey, visible ? result.devils : [], result.sunVisible, {
      active: visible,
      reducedMotion,
    });

    if (result.statusLabel !== lastStatus) {
      lastStatus = result.statusLabel;
      obs.event('render.dust_devils.state', {
        status: result.statusLabel,
        count: result.devils.length,
      });
    }

    if (!visible) {
      renderHud('Dust devils hidden', result.statusLabel);
    } else if (result.devils.length > 0) {
      renderHud(
        `Dust Devils · ${result.statusLabel} · ${result.devils.length} vortices`,
        result.statusLabel,
      );
    } else {
      renderHud(`Dust Devils · ${result.statusLabel}`, result.statusLabel);
    }
  };

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    activeKey = ringKey(spec);
    lastStatus = '';
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    obs.event('render.dust_devils.toggle', { visible });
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
    if (!shouldIgnoreDustDevilsKeyEvent(e, doc)) {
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
    if (stopped || shouldIgnoreDustDevilsKeyEvent(e, doc)) return;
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
    refresh();
  };
  mql?.addEventListener?.('change', onReducedMotionChange);

  const tick = (frameMs: number): void => {
    if (stopped) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && !doc.hidden && nowMs - lastRefreshMs >= 500) {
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
    renderHud('Calibrating dust devils...', 'SUNLIT');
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
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-dd-hud')) {
          doc.getElementById(DUST_DEVILS_STYLE_ID)?.remove();
        }
      } catch {
        // Ignore detached style errors.
      }
    },
  };
}
