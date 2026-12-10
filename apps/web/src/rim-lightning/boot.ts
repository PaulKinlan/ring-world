// Main-thread runtime controller & calm WCAG 2.3.1 HUD pill for `?flags=rim-lightning` (#2331).
// Hotkey Alt+Shift+E toggles storm sheet-lightning visibility; observes Clean View,
// prefers-reduced-motion, visibilitychange, and lifecycle cleanup.
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { computeRimLightningActivity, type RimLightningComputeResult } from './activity.ts';
import { createRimLightningSender, type RimLightningSender } from './render-bridge.ts';

export const RIM_LIGHTNING_HOTKEY_CODE = 'KeyE';
const STYLE_ID = 'aw-rim-lightning-styles';
const styleRefCounts = new WeakMap<Document, number>();

const CSS_TEXT = `
.aw-rl-hud {
  position: fixed;
  top: 244px;
  left: 16px;
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid rgba(190, 210, 255, 0.28);
  background: rgba(10, 14, 24, 0.68);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #edf2ff;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  letter-spacing: 0.01em;
  pointer-events: auto;
  user-select: none;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
}
.aw-rl-toggle {
  appearance: none;
  border: 1px solid rgba(190, 210, 255, 0.38);
  background: rgba(118, 154, 255, 0.18);
  color: #eef3ff;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  cursor: pointer;
}
.aw-rl-toggle:hover {
  background: rgba(118, 154, 255, 0.3);
}
.aw-rl-toggle:focus-visible {
  outline: 2px solid #96b8ff;
  outline-offset: 2px;
}
.aw-rl-toggle[aria-pressed='false'] {
  background: rgba(148, 163, 184, 0.12);
  border-color: rgba(148, 163, 184, 0.28);
  color: rgba(226, 232, 240, 0.72);
}
.aw-rl-meta {
  font-variant-numeric: tabular-nums;
  opacity: 0.88;
}
.aw-clean .aw-rl-hud,
body:has(.aw-ui.aw-clean) .aw-rl-hud {
  display: none;
}
@media (max-width: 600px) {
  .aw-rl-hud {
    top: auto;
    bottom: 162px;
    left: 10px;
    padding: 4px 8px;
    font-size: 11px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-rl-hud,
  .aw-rl-toggle {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-rl-hud {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
  }
  .aw-rl-toggle,
  .aw-rl-toggle:hover,
  .aw-rl-toggle[aria-pressed='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-rl-toggle:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface AttachRimLightningOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimLightningSender;
  readonly doc?: Document;
  readonly win?: Window;
}

export interface RimLightningController {
  readonly visible: boolean;
  setVisible(next: boolean): void;
  toggleVisible(): void;
  stop(): void;
}

function safeClassContains(el: Element | null | undefined, cls: string): boolean {
  try {
    return Boolean(el?.classList?.contains?.(cls));
  } catch {
    return false;
  }
}

function isEditableTargetNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const candidate = node as {
    readonly tagName?: unknown;
    readonly isContentEditable?: unknown;
    readonly getAttribute?: (name: string) => string | null;
  };
  if (candidate.isContentEditable === true) return true;
  if (typeof candidate.getAttribute === 'function') {
    const ce = candidate.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    const role = candidate.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  }
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isEditableKeyTarget(ev: KeyboardEvent): boolean {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableTargetNode(node)) return true;
        }
      }
    } catch {
      // Fall back to ev.target check below.
    }
  }
  return isEditableTargetNode(ev.target);
}

/** Shared #5106 input/overlay/Clean-View/IME guard for `Alt+Shift+E`. */
export function shouldIgnoreRimLightningKeyEvent(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!ev || ev.defaultPrevented) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.repeat) return true;
  if (ev.code !== RIM_LIGHTNING_HOTKEY_CODE) return true;

  if (isEditableKeyTarget(ev)) return true;

  if (doc) {
    if (safeClassContains(doc.documentElement, 'aw-clean')) return true;
    if (safeClassContains(doc.body, 'aw-clean')) return true;
    try {
      if (doc.querySelector?.('.aw-ui.aw-clean') != null) return true;
      const openDialog = doc.querySelector?.('dialog[open]');
      if (openDialog && !openDialog.hasAttribute?.('hidden')) return true;
      if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore non-standard stub querySelector implementations.
    }
  }
  return false;
}

function mountStyles(doc: Document): () => void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (count === 0 && !doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS_TEXT;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  return () => {
    const prev = styleRefCounts.get(doc) ?? 1;
    const next = prev > 0 ? prev - 1 : 0;
    if (next === 0) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById?.(STYLE_ID)?.remove?.();
      } catch {
        // Ignore teardown failures on stubbed documents.
      }
    } else {
      styleRefCounts.set(doc, next);
    }
  };
}

function formatMetaText(res: RimLightningComputeResult, reduced: boolean): string {
  const hzText = reduced ? 'calm' : `${res.pulseHz.toFixed(2)}Hz`;
  return `${res.phaseLabel} · ${res.stormPercent}% · ${hzText}`;
}

export function attachRimLightning(
  app: App,
  options: AttachRimLightningOptions = {},
): RimLightningController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sender = options.renderSender ?? createRimLightningSender(options.renderPort);

  let stopped = false;
  let visible = true;
  let currentSpec = app.spec;
  let currentRingKey = currentSpec ? ringKey(currentSpec) : 'default';
  let lastEmittedPhase: RimLightningComputeResult['phaseLabel'] | null = null;
  let rafId = 0;

  let reducedMotion = false;
  let mediaQuery: MediaQueryList | null = null;
  const onMotionChange = (): void => {
    if (stopped || !mediaQuery) return;
    reducedMotion = Boolean(mediaQuery.matches);
    sender?.setReducedMotion(reducedMotion);
    syncOnce(true);
  };
  if (win && typeof win.matchMedia === 'function') {
    try {
      mediaQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mediaQuery?.matches);
      mediaQuery?.addEventListener?.('change', onMotionChange);
    } catch {
      mediaQuery = null;
    }
  }

  let removeStyles: (() => void) | null = null;
  let host: HTMLElement | null = null;
  let toggleBtn: HTMLButtonElement | null = null;
  let metaSpan: HTMLSpanElement | null = null;

  const stopHostKeyLeak = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Space' || ke.code === 'Enter') {
      ke.stopPropagation();
    }
  };

  if (doc && typeof doc.createElement === 'function') {
    removeStyles = mountStyles(doc);
    host = doc.createElement('div');
    host.className = 'aw-rl-hud';
    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', 'Rimwall storm lightning');
    host.dataset.testid = 'rim-lightning-hud';

    toggleBtn = doc.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'aw-rl-toggle';
    toggleBtn.setAttribute('aria-pressed', 'true');
    toggleBtn.setAttribute('title', 'Toggle rimwall lightning (Alt+Shift+E)');
    toggleBtn.textContent = 'Lightning ON (Alt+Shift+E)';

    metaSpan = doc.createElement('span');
    metaSpan.className = 'aw-rl-meta';
    metaSpan.textContent = 'CALM · 0% · 0.12Hz';

    host.appendChild(toggleBtn);
    host.appendChild(metaSpan);
    host.addEventListener('keydown', stopHostKeyLeak);
    (doc.body ?? doc.documentElement)?.appendChild(host);
  }

  const updateHud = (res: RimLightningComputeResult): void => {
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
      toggleBtn.textContent = visible
        ? 'Lightning ON (Alt+Shift+E)'
        : 'Lightning OFF (Alt+Shift+E)';
    }
    if (metaSpan) {
      metaSpan.textContent = formatMetaText(res, reducedMotion);
    }
  };

  const syncOnce = (force = false): void => {
    if (stopped || !currentSpec) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos;
    if (!pos) return;
    const res = computeRimLightningActivity(currentSpec, pos, currentView?.timeS ?? 0);
    updateHud(res);
    if (force || lastEmittedPhase !== res.phaseLabel) {
      if (lastEmittedPhase !== res.phaseLabel) {
        lastEmittedPhase = res.phaseLabel;
        try {
          obs.event('render.rim_lightning.phase', {
            phase: res.phaseLabel,
            stormPercent: res.stormPercent,
            pulseHz: res.pulseHz,
            cells: res.cells.length,
          });
        } catch {
          // Telemetry failure must never interrupt rendering.
        }
      }
    }
    sender?.send(currentRingKey, visible ? res.cells : [], res.activity, {
      active: visible,
      reducedMotion,
    });
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (visible === clean) return;
    visible = clean;
    try {
      obs.event('render.rim_lightning.toggle', { visible });
    } catch {
      // Ignore telemetry failures.
    }
    syncOnce(true);
  };

  const toggleVisible = (): void => {
    setVisible(!visible);
  };

  const onButtonClick = (): void => {
    toggleVisible();
  };
  toggleBtn?.addEventListener('click', onButtonClick);

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped || shouldIgnoreRimLightningKeyEvent(ev, doc)) return;
    ev.preventDefault();
    toggleVisible();
  };
  win?.addEventListener?.('keydown', onKeydown);

  const scheduleTick = (): void => {
    if (stopped || !win || typeof win.requestAnimationFrame !== 'function') return;
    if (doc?.visibilityState === 'hidden') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped) return;
      syncOnce(false);
      scheduleTick();
    });
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'hidden') {
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }
    syncOnce(true);
    if (!rafId) scheduleTick();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      currentRingKey = ringKey(next.spec);
      syncOnce(true);
    }) ?? null;

  syncOnce(true);
  scheduleTick();

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      unsubRing?.();
      win?.removeEventListener?.('keydown', onKeydown);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      mediaQuery?.removeEventListener?.('change', onMotionChange);
      toggleBtn?.removeEventListener('click', onButtonClick);
      host?.removeEventListener('keydown', stopHostKeyLeak);
      try {
        host?.remove?.();
      } catch {
        // Ignore teardown failures on stubbed hosts.
      }
      removeStyles?.();
      removeStyles = null;
      sender.clear(currentRingKey);
      sender.close();
    },
  };
}
