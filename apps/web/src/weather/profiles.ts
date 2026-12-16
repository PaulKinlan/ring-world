// M3/M5 Weather & Storm HUD Bridge v3 helpers (`apps/web/src/weather/profiles.ts`):
// - Aligns 1:1 with `@arcward/worldgen` `#3555` Option B `3L+3W` skylight clarity and 26+ built-in
//   generator meteorological profiles (incl. `bioluminescent-fjords-v1` & `redwood-calderas-v1` + fallback)
// - 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`),
//   isolated `NO_ACTIVE_DOC` Escape guard, and zero-`!important` `@media (forced-colors: active)` CSS.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type GeneratorWeatherProfile,
  hasByLineage,
  isWeatherPosInOneillWindow,
  oneillWeatherBandPairCount,
  resolveWeatherProfileForSpec,
} from '@arcward/worldgen';

/** Sentinel document object ensuring Escape handlers never match across unrelated documents. */
export const NO_ACTIVE_DOC: Readonly<Record<string, never>> = Object.freeze({});

const AUDIO_DIRECTOR_ACTIVE_ATTR = 'data-arcward-audio-director';
const AUDIO_DIRECTOR_STATUS_EVENT = 'arcward:audio-director-status';
const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

export interface AudioDirectorActiveSubscription {
  get(): boolean;
  stop(): void;
}

/**
 * Tracks whether `audio-director` is currently active (matching `audio/soundscape-boot.ts` and
 * `audio/ambience-boot.ts`) so standalone weather audio does not double-stack on its storm engine.
 */
export function subscribeAudioDirectorActive(
  appFlags: readonly string[] | undefined,
  doc: Document | undefined,
  win: Window | undefined,
  onChange: (active: boolean) => void,
): AudioDirectorActiveSubscription {
  const hasFlag = Array.isArray(appFlags) && appFlags.includes('audio-director');
  const read = (): boolean => {
    if (hasFlag) return true;
    try {
      if (doc?.documentElement?.getAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR) === 'on') return true;
    } catch {
      // Ignore restricted document attribute access.
    }
    try {
      const host = (win ?? globalThis) as unknown as {
        __arcwardAudioDirector?: { getStatus?: () => { readonly active?: boolean } };
      };
      return host[AUDIO_DIRECTOR_GLOBAL_KEY]?.getStatus?.()?.active === true;
    } catch {
      return false;
    }
  };
  let active = read();
  let stopped = false;
  const onStatus = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: unknown }> | undefined)?.detail;
    const next =
      detail &&
      typeof detail === 'object' &&
      !Array.isArray(detail) &&
      Object.hasOwn(detail, 'active')
        ? detail.active === true
        : read();
    if (next === active) return;
    active = next;
    onChange(active);
  };
  try {
    doc?.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onStatus);
  } catch {
    // Ignore restricted document listener environments.
  }
  return {
    get: () => active,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        doc?.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onStatus);
      } catch {
        // Ignore restricted document listener cleanup.
      }
    },
  };
}

export interface WeatherHabitatProfileContext {
  readonly onOneillWindow: boolean;
  readonly oneillPairCount: number;
  readonly habitatLabel: string;
  readonly generatorId: string;
  readonly flavor: string;
  readonly windScale: number;
  readonly cloudBias: number;
  readonly precipScale: number;
  readonly mistScale: number;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function resolveOptionBPairCountSafe(spec: RingSpec | null | undefined): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    if (rawBands < 2) return 0;
    const fromWorldgen = oneillWeatherBandPairCount(spec);
    if (fromWorldgen > 0) return Math.min(12, fromWorldgen);
    const rounded = Math.floor(rawBands);
    return Math.min(12, rounded % 2 === 0 ? Math.floor(rounded / 2) : rounded);
  }
  const fromWorldgen = oneillWeatherBandPairCount(spec);
  if (fromWorldgen > 0) return Math.min(12, fromWorldgen);
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Curated set of all 26 live built-in generator IDs with bespoke meteorological profiles. */
const WEATHER_CURATED_GENERATOR_IDS: Readonly<Record<string, true>> = {
  'ring-v1': true,
  'oneill-habitat-v1': true,
  'oneill-banded-v1': true,
  'archipelago-v1': true,
  'canyon-rift-v1': true,
  'alpine-fjord-v1': true,
  'terraced-garden-v1': true,
  'volcanic-caldera-v1': true,
  'coral-atoll-v1': true,
  'desert-dunes-v1': true,
  'glacial-icecap-v1': true,
  'fist-of-god-v1': true,
  'karst-towers-v1': true,
  'braided-delta-v1': true,
  'mesa-buttes-v1': true,
  'basalt-columns-v1': true,
  'salt-flats-v1': true,
  'cloud-forest-v1': true,
  'badlands-hoodoos-v1': true,
  'glacial-lagoons-v1': true,
  'sea-stacks-v1': true,
  'limestone-cenotes-v1': true,
  'mangrove-deltas-v1': true,
  'obsidian-steppes-v1': true,
  'bioluminescent-fjords-v1': true,
  'redwood-calderas-v1': true,
};

/** Prototype-safe check for whether `id` has a curated Weather HUD meteorological profile. */
export function hasCuratedWeatherGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const key = stripControlChars(id).trim().toLowerCase();
  if (!key) return false;
  return hasByLineage(WEATHER_CURATED_GENERATOR_IDS, key);
}

function resolveOptionBWindowSafe(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  pairCount: number,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    pairCount <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return false;
  }
  if (oneillWeatherBandPairCount(spec) > 0) {
    return isWeatherPosInOneillWindow(spec, pos);
  }
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0) return false;
  const raw = absS(pos);
  const sAbs = Number.isFinite(raw)
    ? floorMod(raw, circ)
    : (() => {
        const tiles = circ / TILE_BASE_M;
        if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
        const wrapped = floorMod(
          floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circ),
          circ,
        );
        return Number.isFinite(wrapped) ? wrapped : 0;
      })();
  const stripCount = pairCount * 2;
  const idx = Math.floor((sAbs / circ) * stripCount) % stripCount;
  return idx % 2 === 1;
}

/**
 * Resolves live `#3555` O'Neill Option B `3L+3W` skylight clarity and 26+ generator meteorological
 * profile metadata cleanly without ever throwing on partial or unknown specs.
 */
export function resolveWeatherHabitatContext(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): WeatherHabitatProfileContext {
  const profile: GeneratorWeatherProfile = resolveWeatherProfileForSpec(spec);
  const oneillPairCount = resolveOptionBPairCountSafe(spec);
  const onOneillWindow = resolveOptionBWindowSafe(spec, pos, oneillPairCount);
  const habitatLabel =
    spec?.ends !== 'caps'
      ? 'Open Ring'
      : oneillPairCount <= 0
        ? "O'Neill Solid"
        : onOneillWindow
          ? `O'Neill ${oneillPairCount}+${oneillPairCount} · Glass Skylight`
          : `O'Neill ${oneillPairCount}+${oneillPairCount} · Land Strip`;
  return {
    onOneillWindow,
    oneillPairCount,
    habitatLabel,
    generatorId: profile.generatorId,
    flavor: profile.flavor,
    windScale: profile.windScale,
    cloudBias: profile.cloudBias,
    precipScale: profile.precipScale,
    mistScale: profile.mistScale,
  };
}

/** True when Clean View is active across all 4 canonical Arcward selectors. */
export function isWeatherCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Isolated capture-phase Escape check verifying owner document (`NO_ACTIVE_DOC` safe),
 * non-composing/unmodified Escape, Clean View guard, no open modal dialog, and active focus
 * inside the weather telemetry pill.
 */
export function shouldDismissWeatherHudOnEscape(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
  pillEl: HTMLElement | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): boolean {
  if (!ev || !doc || !pillEl || pillEl.hidden) return false;
  if (activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (isWeatherCleanViewActive(doc)) return false;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const active = doc.activeElement;
  if (!active) return false;
  try {
    return active === pillEl || (typeof pillEl.contains === 'function' && pillEl.contains(active));
  } catch {
    return false;
  }
}

/** Zero-`!important` Weather Telemetry HUD stylesheet with wide-Share/Help/Options clearance, mobile clamp, 4-selector Clean View & forced-colors. */
export const WEATHER_HUD_CSS = `
.aw-weather-pill {
  position: fixed;
  right: 16px;
  top: 88px;
  left: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  min-width: 236px;
  max-width: min(296px, calc(100dvw - 24px));
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(11, 15, 22, 0.88);
  color: #e2e8f0;
  backdrop-filter: blur(8px);
  font: 12px/1.4 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  user-select: none;
  transition: border-color 180ms ease-out;
}
:where(body:has(.aw-p-help:not([hidden]), .aw-p-options:not([hidden]))) .aw-weather-pill:not(.aw-weather-hosted) {
  top: 148px;
}
:where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-weather-pill:not(.aw-weather-hosted) {
  top: 196px;
}
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .aw-weather-pill:not(.aw-weather-hosted) {
  top: 204px;
}
.aw-weather-pill.aw-weather-hosted {
  position: static;
  flex: 0 0 auto;
  z-index: auto;
}
.aw-weather-pill.aw-weather-strike-pulse {
  border-color: rgba(186, 230, 253, 0.92);
}
.aw-weather-pill[hidden],
html.aw-clean .aw-weather-pill,
body.aw-clean .aw-weather-pill,
.aw-clean .aw-weather-pill,
body:has(.aw-ui.aw-clean) .aw-weather-pill,
.aw-clean .aw-weather-pill.aw-weather-hosted {
  display: none;
}
.aw-weather-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-weather-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.aw-weather-title {
  font-weight: 600;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #38bdf8;
}
.aw-weather-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  color: #7dd3fc;
  background: rgba(12, 42, 68, 0.55);
  border: 1px solid rgba(125, 211, 252, 0.48);
  white-space: nowrap;
}
.aw-weather-badge::before {
  content: '●';
  font-size: 9px;
  line-height: 1;
}
.aw-weather-badge[data-severity="watch"] {
  color: #f0e442;
  background: rgba(66, 56, 10, 0.55);
  border: 1px dashed rgba(240, 228, 66, 0.78);
}
.aw-weather-badge[data-severity="watch"]::before {
  content: '▲';
}
.aw-weather-badge[data-severity="warning"] {
  color: #ff9666;
  background: rgba(74, 24, 12, 0.68);
  border: 2px double rgba(255, 150, 102, 0.92);
}
.aw-weather-badge[data-severity="warning"]::before {
  content: '◆';
}
.aw-weather-meta {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-weather-line {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  margin: 2px 0;
}
.aw-weather-val {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #f8fafc;
  text-align: end;
}
.aw-weather-caption {
  margin-top: 6px;
  font-size: 11px;
  color: #fbbf24;
  min-height: 15px;
}
.aw-weather-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.aw-ui button.aw-weather-btn,
.aw-weather-btn {
  flex: 1;
  background: rgba(30, 41, 59, 0.9);
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.36);
  border-radius: 5px;
  padding: 4px 8px;
  font: 11px system-ui, sans-serif;
  cursor: pointer;
  white-space: nowrap;
}
.aw-ui button.aw-weather-btn[data-action="scan-front"],
.aw-weather-btn[data-action="scan-front"] {
  flex: 0 0 auto;
}
.aw-ui button.aw-weather-btn:hover:not(:disabled),
.aw-weather-btn:hover:not(:disabled) {
  border-color: #38bdf8;
}
.aw-ui button.aw-weather-btn:disabled,
.aw-weather-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-ui button.aw-weather-btn:focus-visible,
.aw-weather-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-weather-flash {
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-world, 9);
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(ellipse 68% 48% at var(--aw-flash-x, 58%) 16%, rgba(224, 242, 254, 0.44) 0%, rgba(186, 230, 253, 0.18) 46%, rgba(186, 230, 253, 0) 78%);
  transition: opacity 380ms cubic-bezier(0.16, 1, 0.3, 1);
}
.aw-weather-flash.aw-weather-flash-on {
  opacity: var(--aw-flash-peak, 0.85);
  transition: opacity 24ms linear;
}
html.aw-clean .aw-weather-flash,
body.aw-clean .aw-weather-flash,
.aw-clean .aw-weather-flash,
body:has(.aw-ui.aw-clean) .aw-weather-flash {
  display: none;
}
@media (max-width: 600px) {
  .aw-weather-pill:not(.aw-weather-hosted) {
    left: 12px;
    right: 12px;
    top: 64px;
    min-width: 0;
    width: calc(100dvw - 24px);
    max-width: calc(100dvw - 24px);
    max-height: calc(100dvh - 140px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .aw-ui button.aw-weather-btn,
  .aw-weather-btn {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-weather-flash,
  .aw-weather-flash.aw-weather-flash-on {
    display: none;
    opacity: 0;
    transition: none;
  }
  .aw-weather-pill {
    transition: none;
  }
}
@media (forced-colors: active) {
  aside[data-panel="weather"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-weather-badge,
  .aw-weather-badge[data-severity="watch"],
  .aw-weather-badge[data-severity="warning"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-weather-title,
  .aw-weather-meta,
  .aw-weather-val,
  .aw-weather-caption {
    color: CanvasText;
  }
  .aw-weather-btn,
  .aw-ui button.aw-weather-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-weather-btn:hover:not(:disabled),
  .aw-ui button.aw-weather-btn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-weather-btn:disabled,
  .aw-ui button.aw-weather-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-weather-btn:focus-visible,
  .aw-ui button.aw-weather-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
