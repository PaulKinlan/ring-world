// Lazy-loaded `?flags=craft-slipstream` telemetry streamer, accessible pill HUD, and
// collision-free `Alt+Shift+S` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type CraftSlipstreamSender, createCraftSlipstreamSender } from './render-bridge.ts';
import { buildCraftSlipstreamSample } from './wake.ts';

export const CRAFT_SLIPSTREAM_HOTKEY_CODE = 'KeyS';

export interface CraftSlipstreamController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachCraftSlipstreamOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: CraftSlipstreamSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

const STYLE_ID = 'aw-craft-slipstream-styles';
const styleRefCounts = new WeakMap<Document, number>();

export const CRAFT_SLIPSTREAM_CSS = `
.aw-cs-hud {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 20px);
  box-sizing: border-box;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(90, 224, 255, 0.40);
  background: rgba(10, 16, 26, 0.84);
  color: #e8f8ff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-cs-hud[data-mach="true"] {
  border-color: rgba(255, 200, 84, 0.82);
}
.aw-cs-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-cs-btn:focus-visible {
  outline: 2px solid #5ae0ff;
  outline-offset: 2px;
}
html.aw-clean .aw-cs-hud,
body.aw-clean .aw-cs-hud,
.aw-clean .aw-cs-hud,
.aw-ui.aw-clean .aw-cs-hud,
body:has(.aw-ui.aw-clean) .aw-cs-hud {
  display: none;
}
@media (max-width: 680px) {
  .aw-cs-hud {
    max-width: calc(100dvw - 16px);
    padding: 4px 10px;
  }
  .aw-cs-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-cs-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-cs-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-cs-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-cs-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyles(doc: Document): () => void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CRAFT_SLIPSTREAM_CSS;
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

/** Guards `Alt+Shift+S` cleanly against `KeyS`/`Shift+S`, Clean View, modals, IME, and editable controls. */
export function shouldIgnoreCraftSlipstreamKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== CRAFT_SLIPSTREAM_HOTKEY_CODE) return true;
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
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachCraftSlipstream(
  app: App,
  opts: AttachCraftSlipstreamOptions = {},
): CraftSlipstreamController {
  const safeOpts: AttachCraftSlipstreamOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: CraftSlipstreamSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createCraftSlipstreamSender(safeOpts.renderPort) : null);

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
  let lastMach = false;
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const releaseStyles = acquireStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-cs-hud';
  host.setAttribute('data-panel', 'craft-slipstream');

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-cs-btn';
  toggleBtn.setAttribute('aria-pressed', 'true');
  toggleBtn.textContent = 'Slipstream ON (Alt+Shift+S)';

  host.appendChild(statusSpan);
  host.appendChild(toggleBtn);
  doc.body?.appendChild(host);

  const renderHud = (text: string, mach: boolean): void => {
    if (statusSpan.textContent !== text) {
      statusSpan.textContent = text;
    }
    const nextMach = mach ? 'true' : 'false';
    if (host.dataset.mach !== nextMach) {
      host.dataset.mach = nextMach;
    }
    const nextPressed = visible ? 'true' : 'false';
    if (toggleBtn.getAttribute('aria-pressed') !== nextPressed) {
      toggleBtn.setAttribute('aria-pressed', nextPressed);
    }
    const nextLabel = visible ? 'Slipstream ON (Alt+Shift+S)' : 'Slipstream OFF (Alt+Shift+S)';
    if (toggleBtn.textContent !== nextLabel) {
      toggleBtn.textContent = nextLabel;
    }
  };

  const refresh = (): void => {
    if (stopped || !activeSpec || !activeKey) return;
    const view = app.readCurrentView?.();
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const craft = readLatestCraftTelemetry(app);
    const sample = buildCraftSlipstreamSample(activeSpec, pos, craft);

    sender?.send(activeKey, visible ? sample.nodes : [], sample.craft, {
      active: visible,
      reducedMotion,
    });

    if (sample.machActive !== lastMach) {
      lastMach = sample.machActive;
      obs.event('render.craft_slipstream.mach', {
        mach: sample.machActive,
        tier: sample.craft.tier,
        speedMps: Math.round(sample.speedMps),
      });
    }

    if (!visible) {
      renderHud('Slipstream hidden', false);
    } else if (sample.nodes.length === 0) {
      renderHud('Slipstream · idle', false);
    } else if (sample.machActive) {
      renderHud(
        `Mach Shock · ${sample.craft.tier.toUpperCase()} · ${Math.round(sample.speedMps)} m/s`,
        true,
      );
    } else {
      renderHud(
        `Slipstream · ${sample.craft.tier.toUpperCase()} · ${Math.round(sample.speedMps)} m/s`,
        false,
      );
    }
  };

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    activeKey = ringKey(spec);
    lastMach = false;
    lastRefreshMs = -1000;
    refresh();
  };

  const cancelLoop = (): void => {
    const active = rafId;
    rafId = null;
    if (active !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(active);
      } catch {
        // Isolate cancelAnimationFrame failures.
      }
    }
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.craft_slipstream.toggle', { visible });
    } catch {
      // Isolate telemetry failures.
    }
    refresh();
    if (visible && !isDocHidden()) {
      scheduleLoop();
    } else {
      cancelLoop();
    }
  };

  const toggleVisible = (): void => {
    if (stopped) return;
    setVisible(!visible);
  };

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
  const onHostKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.target && typeof host.contains === 'function' && !host.contains(e.target as Node)) {
      return;
    }
    if (!shouldIgnoreCraftSlipstreamKeyEvent(e, doc)) {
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
    if (stopped || shouldIgnoreCraftSlipstreamKeyEvent(e, doc)) return;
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
    rafId = null;
    if (stopped || !visible || isDocHidden()) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && nowMs - lastRefreshMs >= 100) {
      lastRefreshMs = nowMs;
      refresh();
    }
    scheduleLoop();
  };

  const scheduleLoop = (): void => {
    if (stopped || !visible || isDocHidden() || rafId !== null) return;
    if (typeof win?.requestAnimationFrame !== 'function') return;
    try {
      rafId = win.requestAnimationFrame(tick);
    } catch {
      rafId = null;
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else if (visible) {
      lastRefreshMs = -1000;
      refresh();
      scheduleLoop();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  if (app?.spec) {
    onRing(app.spec);
  } else {
    renderHud('Slipstream ready...', false);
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
      if (!stopped) refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => unsubRing?.(),
        () => win?.removeEventListener('keydown', onKeyDown),
        () => doc.removeEventListener?.('visibilitychange', onVisibilityChange),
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
          // Isolate teardown errors.
        }
      }
    },
  };
}
