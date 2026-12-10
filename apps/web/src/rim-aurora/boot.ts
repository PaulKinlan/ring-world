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
const styleRefCounts = new WeakMap<Document, number>();

export const RIM_AURORA_HUD_CSS = `
.aw-ra-hud {
  box-sizing: border-box;
  position: fixed;
  top: 204px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 24px);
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
.aw-ra-btn:focus-visible {
  outline: 2px solid #5ef8c8;
  outline-offset: 2px;
}
html.aw-clean .aw-ra-hud,
body.aw-clean .aw-ra-hud,
.aw-clean .aw-ra-hud,
[data-aw-clean] .aw-ra-hud,
.aw-photo-mode .aw-ra-hud,
[data-aw-photo-mode] .aw-ra-hud,
.aw-hud-hidden .aw-ra-hud,
body:has(.aw-ui.aw-clean) .aw-ra-hud {
  display: none;
}
@media (max-width: 600px) {
  .aw-ra-hud {
    top: auto;
    bottom: 120px;
    gap: 8px;
    padding: 4px 10px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .aw-ra-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ra-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ra-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ra-btn {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ra-btn:focus-visible {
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
  style.textContent = RIM_AURORA_HUD_CSS;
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
    if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-ra-hud')) {
      doc.getElementById?.(STYLE_ID)?.remove();
    }
  } catch {
    // Ignore detached style errors.
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

/** Guards `Alt+Shift+A` cleanly against plain `KeyA`/`Shift+A`/`Ctrl+Alt+A`, Clean View, modals, IME, and inputs. */
export function shouldIgnoreRimAuroraKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== RIM_AURORA_HOTKEY_CODE) return true;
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
      // Fall through to editable target checks if querySelector fails.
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
      // Fall through to e.target / activeElement checks.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export function attachRimAurora(app: App, opts: AttachRimAuroraOptions = {}): RimAuroraController {
  const safeOpts: AttachRimAuroraOptions = isPlainRecord(opts)
    ? (opts as AttachRimAuroraOptions)
    : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: RimAuroraSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createRimAuroraSender(safeOpts.renderPort) : null);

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

  acquireStyles(doc);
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
    let view: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    try {
      view = app?.readCurrentView?.() ?? null;
    } catch {
      view = null;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const result = computeRimAuroraActivity(activeSpec, pos, timeS);

    try {
      sender?.send(activeKey, visible ? result.curtains : [], result.activity, {
        active: visible,
        reducedMotion,
      });
    } catch {
      // Ignore sender failures on torn-down ports.
    }

    if (result.phaseLabel !== lastPhase) {
      lastPhase = result.phaseLabel;
      try {
        obs.event('render.rim_aurora.phase', {
          phase: result.phaseLabel,
          stormPercent: result.stormPercent,
        });
      } catch {
        // Ignore telemetry errors.
      }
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
    const nextKey = safeRingKey(spec);
    if (!nextKey) return;
    activeSpec = spec;
    activeKey = nextKey;
    lastPhase = 'QUIET';
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.rim_aurora.toggle', { visible });
    } catch {
      // Ignore telemetry errors.
    }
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
    if (!shouldIgnoreRimAuroraKeyEvent(e, doc)) {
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

  const scheduleTick = (): void => {
    if (stopped || rafId !== null || doc.hidden === true) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(tick);
      } catch {
        rafId = null;
      }
    }
  };

  const cancelTick = (): void => {
    if (rafId === null) return;
    const id = rafId;
    rafId = null;
    if (typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(id);
      } catch {
        // Ignore teardown errors.
      }
    }
  };

  const tick = (frameMs: number): void => {
    rafId = null;
    if (stopped || doc.hidden === true) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && nowMs - lastRefreshMs >= 500) {
      lastRefreshMs = nowMs;
      refresh();
    }
    scheduleTick();
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc.hidden === true) {
      cancelTick();
    } else {
      scheduleTick();
    }
  };
  if (typeof doc.addEventListener === 'function') {
    try {
      doc.addEventListener('visibilitychange', onVisibilityChange);
    } catch {
      // Ignore stub document errors.
    }
  }

  if (app?.spec) {
    onRing(app.spec);
  } else {
    renderHud('Monitoring rim aurora...', 'QUIET');
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) onRing(next.spec);
    });
  } catch {
    unsubRing = undefined;
  }

  scheduleTick();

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
      cancelTick();
      try {
        doc.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown);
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
    },
  };
}
