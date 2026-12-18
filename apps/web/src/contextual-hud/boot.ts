// Runtime controller for `?flags=contextual-hud` (Contextual Auto-Show HUD Declutter, #2822).
// Drives smooth CSS opacity/collapse visibility via `data-chud-*` attributes on `<html>`,
// never fighting a panel's own `[hidden]` attribute, with zero `innerHTML` and `#5106`-safe CSS.
import { obs } from '@arcward/obs';
import {
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  normalizeCavesHudDetail,
  normalizeThermalDetail,
  normalizeWeatherHudDetail,
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import {
  type ContextualHudKeyEvent,
  type ContextualHudState,
  type ContextualPanelVisibility,
  defaultContextualHudState,
  evaluateContextualHud,
  shouldToggleContextualHudPeek,
} from './rules.ts';

export const CONTEXTUAL_HUD_STYLE_ID = 'aw-contextual-hud-style';
export const CONTEXTUAL_HUD_PEEK_PILL_CLASS = 'aw-chud-peek-pill';

const DATASET_ATTRS = {
  active: 'data-chud-active',
  peek: 'data-chud-peek',
  thermals: 'data-chud-thermals',
  'caves-hud': 'data-chud-caves',
  'weather-hud': 'data-chud-weather',
  craft: 'data-chud-craft',
  'flight-deck': 'data-chud-flight-deck',
} as const;

export const CONTEXTUAL_HUD_CSS = `
html[data-chud-active="true"] [data-panel="thermals"],
html[data-chud-active="true"] [data-panel="caves-hud"],
html[data-chud-active="true"] [data-panel="weather-hud"],
/* The picker is an action, not telemetry. Only fade its instruments. */
html[data-chud-active="true"] [data-panel="craft"] .aw-craft-instruments,
html[data-chud-active="true"] .aw-flight-deck {
  transition: opacity 220ms ease, transform 220ms ease, visibility 0s linear 0s;
}
html[data-chud-active="true"][data-chud-thermals="hide"] [data-panel="thermals"]:not([hidden]),
html[data-chud-active="true"][data-chud-caves="hide"] [data-panel="caves-hud"]:not([hidden]),
html[data-chud-active="true"][data-chud-weather="hide"] [data-panel="weather-hud"]:not([hidden]),
html[data-chud-active="true"][data-chud-craft="hide"] .aw-craft-instruments:not([hidden]) {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(4px);
  max-height: 0;
  margin-top: 0;
  margin-bottom: 0;
  padding-top: 0;
  padding-bottom: 0;
  border-top-width: 0;
  border-bottom-width: 0;
  overflow: hidden;
  transition: opacity 220ms ease, transform 220ms ease, visibility 0s linear 220ms;
}
html[data-chud-active="true"][data-chud-flight-deck="hide"] .aw-flight-deck:not([hidden]) {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 220ms ease, visibility 0s linear 220ms;
}
.aw-chud-peek-pill {
  box-sizing: border-box;
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  max-width: calc(100vw - 24px);
  min-height: 28px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 200, 114, 0.58);
  background: rgba(10, 15, 24, 0.92);
  color: #f3f6fb;
  font: 600 12px/1.25 system-ui, -apple-system, "Segoe UI", sans-serif;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(10px);
  cursor: pointer;
  pointer-events: auto;
}
.aw-chud-peek-pill[hidden] {
  display: none;
}
.aw-chud-peek-pill:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .aw-chud-peek-pill {
    min-height: 36px;
    padding: 6px 14px;
  }
}
html.aw-clean .aw-chud-peek-pill,
body.aw-clean .aw-chud-peek-pill,
.aw-ui.aw-clean .aw-chud-peek-pill,
.aw-clean .aw-chud-peek-pill,
body:has(.aw-ui.aw-clean) .aw-chud-peek-pill {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  html[data-chud-active="true"] [data-panel="thermals"],
  html[data-chud-active="true"] [data-panel="caves-hud"],
  html[data-chud-active="true"] [data-panel="weather-hud"],
  html[data-chud-active="true"] [data-panel="craft"] .aw-craft-instruments,
  html[data-chud-active="true"] .aw-flight-deck {
    transition: none;
  }
  html[data-chud-active="true"][data-chud-thermals="hide"] [data-panel="thermals"]:not([hidden]),
  html[data-chud-active="true"][data-chud-caves="hide"] [data-panel="caves-hud"]:not([hidden]),
  html[data-chud-active="true"][data-chud-weather="hide"] [data-panel="weather-hud"]:not([hidden]),
  html[data-chud-active="true"][data-chud-craft="hide"] .aw-craft-instruments:not([hidden]) {
    transform: none;
    transition: none;
  }
  html[data-chud-active="true"][data-chud-flight-deck="hide"] .aw-flight-deck:not([hidden]) {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-chud-peek-pill {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-chud-peek-pill:focus-visible {
    outline: 2px solid Highlight;
    border-color: Highlight;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

function acquireStyle(doc: Document | undefined): () => void {
  if (!doc || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing =
      typeof doc.getElementById === 'function' ? doc.getElementById(CONTEXTUAL_HUD_STYLE_ID) : null;
    if (!existing && doc.head && typeof doc.head.appendChild === 'function') {
      const nextStyle = doc.createElement('style');
      nextStyle.id = CONTEXTUAL_HUD_STYLE_ID;
      nextStyle.textContent = CONTEXTUAL_HUD_CSS;
      doc.head.appendChild(nextStyle);
    }
  } catch {
    // Isolate style injection errors on minimal document stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        doc.getElementById?.(CONTEXTUAL_HUD_STYLE_ID)?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Isolate detached style cleanup errors.
    }
  };
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate telemetry and teardown errors so cleanup completes cleanly.
  }
}

export interface AttachContextualHudOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
}

export interface ContextualHudHandle {
  /** Current normalized observation state. */
  getState(): ContextualHudState;
  /** Latest computed panel visibility map. */
  getVisibility(): ContextualPanelVisibility;
  /** Toggles or explicitly sets the `Alt+Shift+K` peek-all override. */
  setPeekAll(peek?: boolean): boolean;
  /** Tears down listeners, styles, badge, and root attributes. */
  stop(): void;
}

function setRootAttr(root: HTMLElement | null | undefined, name: string, value: string): void {
  if (!root || typeof root.setAttribute !== 'function') return;
  if (typeof root.getAttribute === 'function' && root.getAttribute(name) === value) return;
  root.setAttribute(name, value);
}

function removeRootAttr(root: HTMLElement | null | undefined, name: string): void {
  if (!root || typeof root.removeAttribute !== 'function') return;
  root.removeAttribute(name);
}

export function attachContextualHud(
  app: App,
  opts: AttachContextualHudOptions = {},
): ContextualHudHandle {
  const safeOpts: AttachContextualHudOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const root = doc?.documentElement;

  let stopped = false;
  let initialMode: 'walk' | 'fly' = 'walk';
  try {
    const initialView = app?.readCurrentView?.();
    if (initialView?.mode === 'fly' || initialView?.mode === 'walk') {
      initialMode = initialView.mode;
    }
  } catch {
    initialMode = 'walk';
  }
  let state: ContextualHudState = defaultContextualHudState(initialMode);
  let visibility: ContextualPanelVisibility = evaluateContextualHud(state);

  const releaseStyle = acquireStyle(doc);
  let peekPill: HTMLButtonElement | null = null;

  if (doc && typeof doc.createElement === 'function') {
    if (doc.body && typeof doc.body.appendChild === 'function') {
      try {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = CONTEXTUAL_HUD_PEEK_PILL_CLASS;
        btn.hidden = true;
        const peekKey = localizeShortcutLabel('Alt+Shift+K', win?.navigator);
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', `Exit HUD peek all mode (${peekKey})`);
        btn.textContent = `HUD Peek · ${peekKey}`;
        doc.body.appendChild(btn);
        peekPill = btn;
      } catch {
        peekPill = null;
      }
    }
  }

  const syncDom = (): void => {
    if (stopped) return;
    visibility = evaluateContextualHud(state);
    setRootAttr(root, DATASET_ATTRS.active, 'true');
    setRootAttr(root, DATASET_ATTRS.peek, state.peekAll ? 'true' : 'false');
    setRootAttr(root, DATASET_ATTRS.thermals, visibility.thermals ? 'show' : 'hide');
    setRootAttr(root, DATASET_ATTRS['caves-hud'], visibility['caves-hud'] ? 'show' : 'hide');
    setRootAttr(root, DATASET_ATTRS['weather-hud'], visibility['weather-hud'] ? 'show' : 'hide');
    setRootAttr(root, DATASET_ATTRS.craft, visibility.craft ? 'show' : 'hide');
    setRootAttr(root, DATASET_ATTRS['flight-deck'], visibility['flight-deck'] ? 'show' : 'hide');

    if (peekPill) {
      const nextHidden = !state.peekAll;
      if (peekPill.hidden !== nextHidden) peekPill.hidden = nextHidden;
      const pressed = state.peekAll ? 'true' : 'false';
      if (
        typeof peekPill.getAttribute !== 'function' ||
        peekPill.getAttribute('aria-pressed') !== pressed
      ) {
        peekPill.setAttribute('aria-pressed', pressed);
      }
    }
  };

  const updateState = (patch: Partial<ContextualHudState>): void => {
    if (stopped) return;
    const next: ContextualHudState = { ...state, ...patch };
    if (
      next.mode === state.mode &&
      next.gliding === state.gliding &&
      next.craftTier === state.craftTier &&
      next.caveActive === state.caveActive &&
      next.caveEnclosure === state.caveEnclosure &&
      next.weatherActive === state.weatherActive &&
      next.weatherPrecipKind === state.weatherPrecipKind &&
      next.weatherPrecipRate === state.weatherPrecipRate &&
      next.weatherFrontPhase === state.weatherFrontPhase &&
      next.weatherStormCellDistM === state.weatherStormCellDistM &&
      next.weatherWindSpeedMps === state.weatherWindSpeedMps &&
      next.peekAll === state.peekAll
    ) {
      return;
    }
    state = next;
    syncDom();
  };

  const setPeekAll = (peek?: boolean): boolean => {
    if (stopped) return false;
    const next = peek ?? !state.peekAll;
    if (next !== state.peekAll) {
      updateState({ peekAll: next });
      safeCall(() => obs.event('contextual_hud.peek', { peekAll: next }));
    }
    return state.peekAll;
  };

  const onPillClick = (): void => {
    if (stopped) return;
    setPeekAll(false);
  };
  peekPill?.addEventListener('click', onPillClick);

  const onThermals = (ev: Event): void => {
    if (stopped) return;
    const detail = normalizeThermalDetail((ev as CustomEvent<unknown>).detail);
    if (!detail) return;
    updateState({ gliding: detail.active && Boolean(detail.gliding) });
  };

  const onCaves = (ev: Event): void => {
    if (stopped) return;
    const detail = normalizeCavesHudDetail((ev as CustomEvent<unknown>).detail);
    if (!detail) return;
    updateState({
      caveActive: detail.active,
      caveEnclosure: detail.active ? detail.enclosure : 0,
    });
  };

  const onWeather = (ev: Event): void => {
    if (stopped) return;
    const detail = normalizeWeatherHudDetail((ev as CustomEvent<unknown>).detail);
    if (!detail) return;
    if (!detail.active) {
      updateState({
        weatherActive: false,
        weatherPrecipKind: 'none',
        weatherPrecipRate: 0,
        weatherFrontPhase: 'clear',
        weatherStormCellDistM: 100_000,
        weatherWindSpeedMps: 0,
      });
      return;
    }
    updateState({
      weatherActive: true,
      weatherPrecipKind: detail.precipKind,
      weatherPrecipRate: detail.precipRate,
      weatherFrontPhase: detail.frontPhase,
      weatherStormCellDistM: detail.stormCellDistM,
      weatherWindSpeedMps: detail.windSpeedMps,
    });
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as unknown as ContextualHudKeyEvent & { preventDefault?: () => void };
    if (!shouldToggleContextualHudPeek(keyEv, doc)) return;
    keyEv.preventDefault?.();
    setPeekAll();
  };

  doc?.addEventListener(RING_THERMALS_EVENT, onThermals);
  doc?.addEventListener(CAVES_HUD_EVENT, onCaves);
  doc?.addEventListener(WEATHER_PRECIP_HUD_EVENT, onWeather);
  win?.addEventListener('keydown', onKeyDown);

  if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    for (const readyEvent of [
      RING_THERMALS_READY_EVENT,
      CAVES_HUD_READY_EVENT,
      WEATHER_PRECIP_HUD_READY_EVENT,
    ]) {
      try {
        doc.dispatchEvent(new CustomEvent(readyEvent));
      } catch {
        // Ignore non-DOM mock documents that reject CustomEvent dispatch.
      }
    }
  }

  let offView: (() => void) | undefined;
  try {
    offView = app?.sim?.on('view', (m) => {
      if (stopped || !m || typeof m !== 'object' || Array.isArray(m) || !Object.hasOwn(m, 'mode')) {
        return;
      }
      if (m.mode === 'walk' || m.mode === 'fly') {
        updateState({ mode: m.mode });
      }
    });
  } catch {
    offView = undefined;
  }

  let offCraft: (() => void) | undefined;
  try {
    offCraft = app?.sim?.on('craft', (m) => {
      if (stopped || !m || typeof m !== 'object' || Array.isArray(m) || !Object.hasOwn(m, 'tier')) {
        return;
      }
      if (m.tier === 'none' || m.tier === 'suit' || m.tier === 'flycycle' || m.tier === 'ship') {
        updateState({ craftTier: m.tier });
      }
    });
  } catch {
    offCraft = undefined;
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      const nextMode = next?.mode === 'fly' || next?.mode === 'walk' ? next.mode : state.mode;
      updateState({
        mode: nextMode,
        gliding: false,
        caveActive: false,
        caveEnclosure: 0,
        weatherActive: false,
        weatherPrecipKind: 'none',
        weatherPrecipRate: 0,
        weatherFrontPhase: 'clear',
        weatherStormCellDistM: 100_000,
        weatherWindSpeedMps: 0,
      });
    });
  } catch {
    offRing = undefined;
  }

  syncDom();
  safeCall(() => obs.event('contextual_hud.attached', { mode: state.mode }));

  return {
    getState() {
      return state;
    },
    getVisibility() {
      return visibility;
    },
    setPeekAll,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(offView);
      safeCall(offCraft);
      safeCall(offRing);
      safeCall(() => doc?.removeEventListener(RING_THERMALS_EVENT, onThermals));
      safeCall(() => doc?.removeEventListener(CAVES_HUD_EVENT, onCaves));
      safeCall(() => doc?.removeEventListener(WEATHER_PRECIP_HUD_EVENT, onWeather));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => peekPill?.removeEventListener('click', onPillClick));
      safeCall(() => peekPill?.remove());
      peekPill = null;
      releaseStyle();
      for (const attr of Object.values(DATASET_ATTRS)) {
        safeCall(() => removeRootAttr(root, attr));
      }
    },
  };
}
