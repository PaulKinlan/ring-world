// Lazy-loaded `?flags=arch-sunbeams` crepuscular shaft streamer, accessible pill HUD, and
// collision-free `Alt+Shift+B` visibility toggle (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { cylinderLightSourcesOn } from '../flags/cylinder-light-sources.ts';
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
const styleRefCounts = new WeakMap<Document, number>();

export const ARCH_SUNBEAMS_HUD_CSS = `
.aw-sb-hud {
  box-sizing: border-box;
  position: fixed;
  top: 240px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 24px);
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
.aw-sb-btn:focus-visible {
  outline: 2px solid #ffd26c;
  outline-offset: 2px;
}
html.aw-clean .aw-sb-hud,
body.aw-clean .aw-sb-hud,
.aw-clean .aw-sb-hud,
[data-aw-clean] .aw-sb-hud,
.aw-photo-mode .aw-sb-hud,
[data-aw-photo-mode] .aw-sb-hud,
.aw-hud-hidden .aw-sb-hud,
body:has(.aw-ui.aw-clean) .aw-sb-hud {
  display: none;
}
@media (max-width: 600px) {
  .aw-sb-hud {
    top: auto;
    bottom: 72px;
    gap: 8px;
    padding: 4px 10px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .aw-sb-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sb-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sb-hud {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sb-btn {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sb-btn:focus-visible {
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
  style.textContent = ARCH_SUNBEAMS_HUD_CSS;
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
    if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-sb-hud')) {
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

export function attachArchSunbeams(
  app: App,
  opts: AttachArchSunbeamsOptions = {},
): ArchSunbeamsController {
  const safeOpts: AttachArchSunbeamsOptions = isPlainRecord(opts)
    ? (opts as AttachArchSunbeamsOptions)
    : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: ArchSunbeamsSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createArchSunbeamsSender(safeOpts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let reducedMotion = false;
  // `?flags=cylinder-light-sources`: the render worker picks its light fill from the page's flags once, at start, so this reads them once too.
  const cylinderSources = cylinderLightSourcesOn(app);
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastPhase = 'ZENITH';
  let lastRefreshMs = -1000;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;

  acquireStyles(doc);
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
    let view: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    try {
      view = app?.readCurrentView?.() ?? null;
    } catch {
      view = null;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const timeS = typeof view?.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const result = computeArchSunbeamShafts(activeSpec, pos, timeS, cylinderSources);

    try {
      sender?.send(activeKey, visible ? result.shafts : [], result.lighting, {
        active: visible,
        reducedMotion,
      });
    } catch {
      // Ignore sender errors on closed ports.
    }

    if (result.phaseLabel !== lastPhase) {
      lastPhase = result.phaseLabel;
      try {
        obs.event('render.arch_sunbeams.phase', {
          phase: result.phaseLabel,
          rayCount: result.rayCount,
        });
      } catch {
        // Ignore telemetry errors.
      }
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
    const nextKey = safeRingKey(spec);
    if (!nextKey) return;
    activeSpec = spec;
    activeKey = nextKey;
    lastPhase = 'ZENITH';
    lastRefreshMs = -1000;
    refresh();
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.arch_sunbeams.toggle', { visible });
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
      // Ignore stub document listener errors.
    }
  }

  if (app?.spec) {
    onRing(app.spec);
  } else {
    renderHud('Calibrating arch sunbeams...', 'ZENITH');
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
