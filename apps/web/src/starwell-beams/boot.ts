// Lazy-loaded `?flags=starwell-beams` streamer, accessible pill HUD, and
// collision-free `Alt+Shift+W` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { cylinderLightSourcesOn } from '../flags/cylinder-light-sources.ts';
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
const styleRefCounts = new WeakMap<Document, number>();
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
  box-sizing: border-box;
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 24px);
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
body.aw-clean .aw-sw-hud,
.aw-clean .aw-sw-hud,
[data-aw-clean] .aw-sw-hud,
.aw-photo-mode .aw-sw-hud,
[data-aw-photo-mode] .aw-sw-hud,
.aw-hud-hidden .aw-sw-hud,
body:has(.aw-ui.aw-clean) .aw-sw-hud {
  display: none;
}
@media (max-width: 600px) {
  .aw-sw-hud {
    gap: 8px;
    padding: 4px 10px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .aw-sw-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sw-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sw-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sw-btn,
  .aw-sw-btn:hover,
  .aw-sw-btn:focus-visible {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sw-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyles(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STARWELL_BEAMS_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next > 0) {
    styleRefCounts.set(doc, next);
    return;
  }
  styleRefCounts.delete(doc);
  try {
    doc.getElementById?.(STYLE_ID)?.remove();
  } catch {
    // Ignore detached style errors.
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCleanViewActive(doc: Document): boolean {
  if (
    doc.documentElement?.classList?.contains?.('aw-clean') ||
    doc.documentElement?.classList?.contains?.('aw-photo-mode') ||
    doc.documentElement?.classList?.contains?.('aw-hud-hidden') ||
    doc.documentElement?.hasAttribute?.('data-aw-clean') ||
    doc.documentElement?.hasAttribute?.('data-aw-photo-mode') ||
    doc.body?.classList?.contains?.('aw-clean') ||
    doc.body?.classList?.contains?.('aw-photo-mode') ||
    doc.body?.classList?.contains?.('aw-hud-hidden') ||
    doc.body?.hasAttribute?.('data-aw-clean') ||
    doc.body?.hasAttribute?.('data-aw-photo-mode')
  ) {
    return true;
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
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] as EventTarget | null)) return true;
        }
      }
    } catch {
      // Fall through cleanly if composedPath fails.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachStarwellBeams(
  app: App,
  opts: AttachStarwellBeamsOptions = {},
): StarwellBeamsController {
  const safeOpts: AttachStarwellBeamsOptions = isPlainRecord(opts)
    ? (opts as AttachStarwellBeamsOptions)
    : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: StarwellBeamsSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createStarwellBeamsSender(safeOpts.renderPort) : null);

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
  // `?flags=cylinder-light-sources`: the render worker picks its light fill from the page's flags once, at start, so this reads them once too.
  const cylinderSources = cylinderLightSourcesOn(app);
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  acquireStyles(doc);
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
    let view: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    try {
      view = app?.readCurrentView?.() ?? null;
    } catch {
      view = null;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const sample = computeStarwellBeamField(activeSpec, pos, timeS, cylinderSources, reducedMotion);

    try {
      sender?.send(activeKey, visible ? sample.beams : [], sample.skyLight, {
        active: visible,
        reducedMotion,
      });
    } catch {
      // Ignore sender errors on closed ports.
    }

    const labelText =
      sample.modeLabel === 'VACUUM'
        ? 'Starwell Beams: Vacuum'
        : visible
          ? `Starwell: ${sample.beams.length} shafts (${sample.modeLabel})`
          : 'Starwell Beams: Muted';
    renderHud(labelText, sample.modeLabel);
  };

  const syncReducedMotion = (): void => {
    if (stopped) return;
    reducedMotion = Boolean(mql?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Ignore sender errors.
    }
    refresh();
  };

  if (win && typeof win.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', syncReducedMotion);
      }
    } catch {
      mql = null;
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
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore teardown errors.
      }
    }
    rafId = null;
  };

  const tick = (nowMs: number): void => {
    rafId = null;
    if (stopped || doc.visibilityState === 'hidden') return;
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    if (safeNow - lastRefreshMs >= 320) {
      lastRefreshMs = safeNow;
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
    try {
      rafId = win.requestAnimationFrame(tick);
    } catch {
      rafId = null;
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc.visibilityState === 'hidden') {
      stopRaf();
    } else {
      lastRefreshMs = -1000;
      refresh();
      scheduleRaf();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Ignore stub document listener errors.
  }

  const bindSpec = (spec: RingSpec): void => {
    if (stopped) return;
    activeSpec = spec;
    try {
      activeKey = ringKey(spec);
    } catch (err) {
      try {
        obs.error(err, { kind: 'starwell-beams.ring-key' });
      } catch {
        // Ignore telemetry errors.
      }
      activeKey = '';
      return;
    }
    lastRefreshMs = -1000;
    refresh();
    scheduleRaf();
  };

  if (app?.spec) bindSpec(app.spec);
  if (typeof app?.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange((next) => {
        if (!stopped && next?.spec) bindSpec(next.spec);
      });
    } catch {
      unsubRing = undefined;
    }
  }

  return {
    get visible() {
      return visible;
    },
    setVisible(next) {
      if (stopped) return;
      visible = Boolean(next);
      refresh();
    },
    toggleVisible() {
      if (stopped) return;
      visible = !visible;
      refresh();
    },
    refreshNow() {
      if (!stopped) refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopRaf();
      try {
        unsubRing?.();
      } catch {
        // Ignore ring listener teardown errors.
      }
      unsubRing = undefined;
      try {
        win?.removeEventListener('keydown', onKeyDown);
      } catch {
        // Ignore listener teardown errors.
      }
      try {
        host.removeEventListener('keydown', onHostKeyDown);
      } catch {
        // Ignore listener teardown errors.
      }
      try {
        toggleBtn.removeEventListener('click', onToggleClick);
      } catch {
        // Ignore listener teardown errors.
      }
      try {
        doc.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore listener teardown errors.
      }
      if (mql && typeof mql.removeEventListener === 'function') {
        try {
          mql.removeEventListener('change', syncReducedMotion);
        } catch {
          // Ignore media-query teardown errors.
        }
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore sender teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore port close errors.
      }
      try {
        host.remove();
      } catch {
        // Ignore detached DOM errors.
      }
      releaseStyles(doc);
    },
  };
}

export default attachStarwellBeams;
